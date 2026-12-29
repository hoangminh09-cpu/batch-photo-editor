/** Ready-made picture sizes, for Resize in Batch and in the photo editor. */
const S = (group, list) => list.map(([name, w, h]) => ({ group, name, w, h }));
export const SIZES = [
  ...S('Standard', [['Square', 1512, 1512], ['Portrait', 1512, 2016], ['Landscape', 2016, 1512]]),
  ...S('Social', [
    ['Instagram Post', 1080, 1080], ['Instagram Post 4:5', 1080, 1350], ['Instagram Story', 1080, 1920], ['Instagram Reel', 1080, 1920],
    ['TikTok Post', 1080, 1920], ['TikTok Thumbnail', 1080, 1440], ['YouTube Cover', 1280, 720], ['YouTube Channel Art', 2560, 1440],
    ['Facebook Post', 1200, 628], ['Facebook Cover', 820, 312], ['LinkedIn Banner', 820, 312], ['LinkedIn Profile Picture', 800, 800],
    ['Pinterest', 735, 1102], ['WhatsApp Sticker', 512, 512], ['LINE', 1040, 1040],
  ]),
  ...S('Marketplace', [
    ['Amazon', 2000, 2000], ['eBay', 1600, 1600], ['Etsy Square', 2048, 2048], ['Etsy Landscape', 2700, 2025], ['Shopify Square', 2048, 2048],
    ['Shopify Landscape', 2000, 1800], ['Shopify Portrait', 1600, 2000], ['Facebook Marketplace', 1080, 1080], ['Vinted', 800, 600],
    ['Depop', 1280, 1280], ['Poshmark', 1080, 1080], ['Mercari', 1080, 1080], ['Shopee', 1080, 1080], ['Lazada', 1080, 1080],
    ['Mercado Libre', 1080, 1080], ['Nuvemshop', 1080, 1080], ['WhatsApp Business', 1080, 1080], ['OLX', 640, 480], ['Kaufland', 2048, 2048],
    ['Otto Market', 480, 960], ['Zalando', 1800, 2600], ['Rakuten', 700, 700], ['Mercari JP', 720, 720], ['Creema', 600, 600],
    ['BUYMA', 1000, 1000], ['Qoo10', 800, 800], ['Naver Product', 500, 500], ['Naver Banner', 1920, 400], ['Karrot', 1080, 1080],
    ['G Market', 1000, 1000], ['11st', 1000, 1000], ['Auction', 1000, 1000], ['SSG', 720, 720], ['Idus', 1500, 1500],
    ['KakaoTalk Store', 750, 750], ['LINE Shop', 640, 640], ['MOMO', 1000, 1000], ['Shopline Product', 750, 750], ['Shopline Banner', 1500, 2000],
  ]),
];

const GROUPS = [...new Set(SIZES.map((s) => s.group))];

/** A small outline with the proportions of the size. */
const shape = ({ w, h }) => {
  const k = 20 / Math.max(w, h);
  return `<b style="width:${Math.max(5, Math.round(w * k))}px;height:${Math.max(5, Math.round(h * k))}px"></b>`;
};

/** The list to choose from, narrowed by a search and with the current size marked. */
export function sizeList(query, w, h) {
  const q = query.trim().toLowerCase();
  const found = SIZES.filter((s) => `${s.name} ${s.w}x${s.h} ${s.w}×${s.h} ${s.group}`.toLowerCase().includes(q));
  if (!found.length) return '<p class="hint">No sizes found. Try a platform name or “1080”.</p>';
  return GROUPS.map((g) => {
    const rows = found.filter((s) => s.group === g);
    return rows.length ? `<div class="panel-title" style="margin-top:12px">${g}</div>${rows.map((s) => `<button class="size-row ${s.w === w && s.h === h ? 'active' : ''}" data-size="${s.w}x${s.h}"><i>${shape(s)}</i><span>${s.name}</span><small>${s.w} × ${s.h}</small></button>`).join('')}` : '';
  }).join('');
}
