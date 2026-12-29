"""
Prepares the tap-to-select encoder for phones: python scripts/slim-picker.py in.onnx out.onnx

Peak memory in the browser falls from 2.5 GB to 0.23 GB. Four of SlimSAM's layers compare all 4096 patches of the photo with each other at
once. Here each of them works through the patches in 16
slices, which gives the same numbers. Weights are stored as 8 bit per channel and
other tables as 16 bit; the calculation itself stays 32 bit.
Input: onnx/vision_encoder.onnx from huggingface.co/Xenova/slimsam-77-uniform (Apache-2.0).
Needs: pip install onnx onnxslim numpy
"""
import sys

import numpy as np
import onnx
import onnxslim
from onnx import TensorProto, helper, numpy_helper

SLICES = 16
SIDE = 64  # patches per side

model = onnxslim.slim(sys.argv[1])
graph = model.graph
shapes = {v.name: [d.dim_value for d in v.type.tensor_type.shape.dim] for v in onnx.shape_inference.infer_shapes(model).graph.value_info}
maker = {o: n for n in graph.node for o in n.output}
users = {}
for n in graph.node:
    for x in n.input:
        users.setdefault(x, []).append(n)


def constant(name, values):
    graph.initializer.append(numpy_helper.from_array(np.array(values, np.int64), name))
    return name


rows = SIDE // SLICES
patches = SIDE * SIDE
constant('slice_q', [rows * SIDE] * SLICES)
constant('slice_rows', [rows] * SLICES)
constant('slice_grid', [-1, rows, SIDE, SIDE, SIDE])
constant('slice_flat', [-1, rows * SIDE, patches])

drop, insert = set(), {}
for softmax in [n for n in graph.node if n.op_type == 'Softmax' and shapes[n.output[0]][-1] == patches]:
    flat = maker[softmax.input[0]]
    add_w = maker[flat.input[0]]
    add_h = maker[add_w.input[0]]
    grid = maker[add_h.input[0]]
    scores = maker[grid.input[0]]
    out = users[softmax.output[0]]
    assert [n.op_type for n in (flat, add_w, add_h, grid, scores)] == ['Reshape', 'Add', 'Add', 'Reshape', 'MatMul'] and len(out) == 1
    out = out[0]
    p = softmax.name
    drop |= {n.name for n in (flat, add_w, add_h, grid, scores, softmax, out)}
    part = lambda kind: [f'{p}/{kind}_{i}' for i in range(SLICES)]
    nodes = [
        helper.make_node('Split', [scores.input[0], 'slice_q'], part('q'), f'{p}/split_q', axis=1),
        helper.make_node('Split', [add_h.input[1], 'slice_rows'], part('h'), f'{p}/split_h', axis=1),
        helper.make_node('Split', [add_w.input[1], 'slice_rows'], part('w'), f'{p}/split_w', axis=1),
    ]
    for i in range(SLICES):
        t = lambda kind: f'{p}/{kind}_{i}'
        for op, inputs, name in [
            ('MatMul', [t('q'), scores.input[1]], 'scores'),
            ('Reshape', [t('scores'), 'slice_grid'], 'grid'),
            ('Add', [t('grid'), t('h')], 'add_h'),
            ('Add', [t('add_h'), t('w')], 'add_w'),
            ('Reshape', [t('add_w'), 'slice_flat'], 'flat'),
            ('Softmax', [t('flat')], 'softmax'),
            ('MatMul', [t('softmax'), out.input[1]], 'out'),
        ]:
            nodes.append(helper.make_node(op, inputs, [t(name)], f'{p}/{name}_{i}', **({'axis': -1} if op == 'Softmax' else {})))
    nodes.append(helper.make_node('Concat', part('out'), out.output, f'{p}/join', axis=1))
    insert[out.name] = nodes
print(len(insert), 'layers sliced')

nodes = []
for n in graph.node:
    nodes += insert.get(n.name, [] if n.name in drop else [n])

# Compact storage, expanded again when the model is loaded.
weights = {n.input[1] for n in nodes if n.op_type in ('MatMul', 'Conv')}
expand, stored = [], []
used = {x for n in nodes for x in n.input}
for w in graph.initializer:
    if w.name not in used:
        continue
    a = numpy_helper.to_array(w)
    if a.dtype != np.float32 or a.size < 1000:
        stored.append(w)
        continue
    small = f'{w.name}/stored'
    if w.name in weights:
        axis = 0 if a.ndim == 4 else a.ndim - 1
        scale = np.abs(a).max(axis=tuple(k for k in range(a.ndim) if k != axis)) / 127
        scale[scale == 0] = 1
        q = np.round(a / scale.reshape([-1 if k == axis else 1 for k in range(a.ndim)])).astype(np.int8)
        stored += [numpy_helper.from_array(q, small), numpy_helper.from_array(scale.astype(np.float32), f'{w.name}/scale')]
        stored.append(numpy_helper.from_array(np.zeros(len(scale), np.int8), f'{w.name}/zero'))
        expand.append(helper.make_node('DequantizeLinear', [small, f'{w.name}/scale', f'{w.name}/zero'], [w.name], f'{w.name}/expand', axis=axis))
    else:
        stored.append(numpy_helper.from_array(a.astype(np.float16), small))
        expand.append(helper.make_node('Cast', [small], [w.name], f'{w.name}/expand', to=TensorProto.FLOAT))
del graph.initializer[:]
graph.initializer.extend(stored)
del graph.node[:]
graph.node.extend(expand + nodes)
del graph.value_info[:]
onnx.checker.check_model(model)
onnx.save(model, sys.argv[2])
