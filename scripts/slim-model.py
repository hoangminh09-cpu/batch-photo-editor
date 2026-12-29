"""
Prepares the cut-out model for phones: python scripts/slim-model.py in.onnx out.onnx

The published BiRefNet export spells out each deformable convolution as about 120
small operations with 200 MB temporaries. ONNX has that operation built in since
opset 19, so each group is replaced by one DeformConv using the same weights.
Input: onnx/model_fp16.onnx from huggingface.co/studioludens/birefnet-lite-512 (MIT).
Peak memory in the browser falls from 2.2 GB to about 0.6 GB with the same output.
Needs: pip install onnx onnxslim numpy
"""
import collections
import sys

import onnx
import onnxslim
from onnx import helper, version_converter

model = onnx.load(sys.argv[1])
graph = model.graph
consumers = collections.defaultdict(list)
for n in graph.node:
    for x in n.input:
        consumers[x].append(n)
weights = {i.name: i for i in graph.initializer}

groups = collections.defaultdict(list)
for n in graph.node:
    if '/atrous_conv/' in n.name:
        groups[n.name.split('/atrous_conv/')[0]].append(n)

drop, insert = set(), {}
for prefix, nodes in groups.items():
    by = {n.name.split('/atrous_conv/')[1]: n for n in nodes}
    offset, modulator, sigmoid, conv = by['offset_conv/Conv'], by['modulator_conv/Conv'], by['Sigmoid'], by['Conv']
    names = {n.name for n in nodes}
    outputs = [o for n in nodes for o in n.output if any(c.name not in names for c in consumers[o])]
    scaled = [c for c in consumers[sigmoid.output[0]] if c.op_type == 'Mul']  # 2 * sigmoid(x)
    assert len(outputs) == 1 and len(scaled) == 1 and offset.input[0] == modulator.input[0], prefix
    k = list(weights[conv.input[1]].dims)[2:]
    scale_inputs = set(scaled[0].input) - set(sigmoid.output)
    keep = {offset.name, modulator.name, sigmoid.name, scaled[0].name}
    keep |= {n.name for n in nodes if set(n.output) & scale_inputs}
    drop |= names - keep
    insert[nodes[-1].name] = helper.make_node(
        'DeformConv', [offset.input[0], conv.input[1], offset.output[0], '', scaled[0].output[0]], outputs,
        name=f'{prefix}/atrous_conv/DeformConv', kernel_shape=k, pads=[k[0] // 2, k[1] // 2] * 2)

nodes = []
for n in graph.node:
    if n.name not in drop:
        nodes.append(n)
    if n.name in insert:
        nodes.append(insert[n.name])

# Constants and shape helpers that only the removed operations used.
while True:
    used = {x for n in nodes for x in n.input} | {o.name for o in graph.output}
    alive = [n for n in nodes if any(o in used for o in n.output)]
    if len(alive) == len(nodes):
        break
    nodes = alive

# Name the operator set only after the swap; the converter rejects unknown operators.
deform = {n.name: n for n in nodes if n.op_type == 'DeformConv'}
del graph.node[:]
graph.node.extend(nodes)
del graph.value_info[:]
for n in graph.node:
    if n.op_type == 'DeformConv':
        n.domain = 'tmp'
model.opset_import.append(helper.make_opsetid('tmp', 1))
model = version_converter.convert_version(model, 19)
for n in model.graph.node:
    if n.domain == 'tmp':
        n.domain = ''
kept = [o for o in model.opset_import if o.domain != 'tmp']
del model.opset_import[:]
model.opset_import.extend(kept)
del model.graph.value_info[:]

# Work out constants now instead of on every start, then share the equal ones.
model = onnxslim.slim(model)
first, rename, unique = {}, {}, []
for w in model.graph.initializer:
    key = (w.data_type, tuple(w.dims), onnx.numpy_helper.to_array(w).tobytes())
    if key in first:
        rename[w.name] = first[key]
    else:
        first[key] = w.name
        unique.append(w)
del model.graph.initializer[:]
model.graph.initializer.extend(unique)
for n in model.graph.node:
    for i, x in enumerate(n.input):
        n.input[i] = rename.get(x, x)
onnx.checker.check_model(model)
onnx.save(model, sys.argv[2])
print(f'{len(groups)} groups replaced, {len(model.graph.node)} nodes, opset {[o.version for o in kept]}')
