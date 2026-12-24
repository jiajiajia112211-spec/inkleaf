// samples.js — 内置示例书（原创内容）：示例 TXT 由代码拼出；示例漫画用 Canvas 画 8 页分镜再打包为 CBZ。
// 两者都走真实导入管线，不直接写书架条目。

import { zipSync, strToU8 } from '../vendor/fflate.module.js';

const TXT = `书名：纸上的灯
作者：墨页

第一章 旧书店
雨是从傍晚开始下的。青石巷口那家旧书店没有招牌，只在门框上挂了一盏蒙尘的玻璃灯。林晚推门进去的时候，风铃响了一声，很轻，像有人在她耳边翻过一页纸。
店里比外面更暗，书架一直顶到天花板，空气里是旧纸、樟脑和一点受潮木头的味道。柜台后面坐着一位戴眼镜的老人，正在往一本破了脊的书上贴补纸。
“找什么？”老人没有抬头。
“一本没有名字的书。”林晚把伞靠在门边，“我小时候在这里见过，封面是空白的，里面却有很多灯。”
老人这才抬起眼，看了她一会儿，把手里的书合上。
“那本书不卖。”他说，“它只借，借给需要把路照亮的人。”
林晚笑了笑，以为他在开玩笑。可老人已经起身，从最里面那排书架的最高处，取下一本灰蓝色的册子。

第二章 空白的封面
册子很轻，轻得不像装了纸。封面确实什么也没有，摸上去却有一点温热，像被谁的手掌捂过。
林晚翻开第一页，纸上只有一行很小的字：写下你想去的地方。
“这是什么意思？”
“把你想去的地方写在第一页，它就会为你亮一盏灯。”老人说，“不过要记住，灯只照你已经走过的地方。”
林晚借了那本书，撑开伞走进雨里。回到家，她坐在窗边，把书摊在膝上。窗外是整条街昏黄的灯影，水在玻璃上慢慢地流。
她想了很久，写下三个字：漠河。她想去看看真正的雪。
纸面安静了一会儿。然后，第一页的下方浮出一点极小的光，像有人用毛笔蘸了星子，在纸背轻轻按了一下。

第三章 纸上的光
从那天起，林晚每天晚上都会翻开那本册子。她写下外婆的院子，纸上就亮起一把竹椅、一口水缸、一棵石榴树；她写下大学后门的那条小路，路灯便一盏一盏地亮下去，照亮她曾经走过无数遍的青石台阶。
她渐渐明白老人的话。那些灯不是替她指路，而是替她记得——记得她从哪里来，记得她在哪些地方停过脚。
后来她开始在里面写新的地方。每写一处，纸上就多一盏很小的灯。灯与灯之间隔着空白，像夜里远远的村庄。
冬天的时候，林晚终于去了漠河。她站在没膝的雪里，把册子翻开。第一页上那一点光比从前亮了些，在纸面上微微颤动，像在替她高兴。
回到青石巷，她把书还给老人。
“写完啦？”
“没有。”林晚说，“还差很多。”
老人点点头，把书重新放回书架最高处。门框上的玻璃灯轻轻晃了一下。雨还在下，巷子很长，她一点也不觉得黑。
`;

/** 示例文字书（原文约 3 章，每章 300–500 字） */
export function sampleTxt() {
  return new File([txtToU8(TXT)], '纸上的灯.txt', { type: 'text/plain' });
}

function txtToU8(text) {
  return new TextEncoder().encode(text);
}

/* ---------- 示例漫画：灯与狐狸（8 页，800×1200） ---------- */

function drawPage(ctx, W, H, i) {
  // 背景：雨夜蓝黑渐变
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0E1A26');
  g.addColorStop(0.55, '#122230');
  g.addColorStop(1, '#0A121A');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // 远景山丘
  ctx.fillStyle = 'rgba(22, 40, 52, .9)';
  ctx.beginPath();
  ctx.moveTo(0, H * 0.72);
  ctx.quadraticCurveTo(W * 0.3, H * 0.6, W * 0.55, H * 0.7);
  ctx.quadraticCurveTo(W * 0.8, H * 0.78, W, H * 0.66);
  ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();

  // 雨丝
  ctx.strokeStyle = 'rgba(170, 200, 220, .22)';
  ctx.lineWidth = 2;
  for (let k = 0; k < 46; k++) {
    const x = (k * 97 + i * 53) % W;
    const y = (k * 131 + i * 89) % H;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - 10, y + 26);
    ctx.stroke();
  }

  // 月亮或云
  ctx.fillStyle = 'rgba(210, 228, 240, .16)';
  ctx.beginPath();
  ctx.arc(W * 0.76, H * 0.16, 62, 0, Math.PI * 2);
  ctx.fill();

  // 地面
  ctx.fillStyle = '#0B1118';
  ctx.fillRect(0, H * 0.8, W, H * 0.2);
  ctx.strokeStyle = 'rgba(160, 190, 205, .22)';
  ctx.lineWidth = 3;
  for (let k = 0; k < 6; k++) {
    const y = H * 0.82 + k * 28;
    ctx.beginPath();
    ctx.moveTo((k * 71 + i * 37) % 260, y);
    ctx.lineTo(W - ((k * 53 + i * 29) % 220), y + 6);
    ctx.stroke();
  }

  // 灯：第 1 页只有远处微光，第 2 页起出现在画面中
  const lampX = i === 0 ? W * 0.62 : W * (0.52 + 0.06 * Math.sin(i));
  const lampY = i === 0 ? H * 0.62 : H * 0.66;
  if (i === 0) {
    ctx.fillStyle = 'rgba(255, 196, 110, .28)';
    ctx.beginPath(); ctx.arc(lampX, lampY, 46, 0, Math.PI * 2); ctx.fill();
  } else {
    const glow = ctx.createRadialGradient(lampX, lampY, 4, lampX, lampY, 190);
    glow.addColorStop(0, 'rgba(255, 208, 128, .62)');
    glow.addColorStop(0.4, 'rgba(255, 184, 92, .24)');
    glow.addColorStop(1, 'rgba(255, 184, 92, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(lampX, lampY, 190, 0, Math.PI * 2); ctx.fill();
    // 灯身
    ctx.fillStyle = '#FFD27A';
    ctx.beginPath();
    ctx.moveTo(lampX - 18, lampY - 26);
    ctx.lineTo(lampX + 18, lampY - 26);
    ctx.lineTo(lampX + 28, lampY + 26);
    ctx.lineTo(lampX - 28, lampY + 26);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#7A5326';
    ctx.fillRect(lampX - 24, lampY - 34, 48, 9);
    ctx.fillRect(lampX - 30, lampY + 26, 60, 8);
    ctx.strokeStyle = '#7A5326'; ctx.lineWidth = 5;
    ctx.beginPath(); ctx.arc(lampX, lampY - 44, 14, Math.PI, 0); ctx.stroke();
  }

  // 狐狸（第 1 页没有；第 2 页起出现，位置逐渐靠近灯）
  if (i >= 1) {
    const fx = i === 1 ? W * 0.22 : lampX - 118 - 10 * Math.sin(i * 1.7);
    const fy = H * 0.78;
    const scale = 1;
    ctx.save();
    ctx.translate(fx, fy);
    ctx.scale(scale, scale);
    // 尾巴
    ctx.fillStyle = '#C96A2E';
    ctx.beginPath();
    ctx.moveTo(-86, -6);
    ctx.quadraticCurveTo(-142, -48, -160, -18);
    ctx.quadraticCurveTo(-124, 8, -88, 12);
    ctx.closePath(); ctx.fill();
    // 身体
    ctx.beginPath();
    ctx.ellipse(-28, -26, 62, 36, -0.06, 0, Math.PI * 2);
    ctx.fill();
    // 腿
    ctx.fillRect(-62, -6, 15, 30);
    ctx.fillRect(-24, -2, 15, 26);
    ctx.fillRect(8, -6, 15, 30);
    // 胸毛
    ctx.fillStyle = '#F1E4D2';
    ctx.beginPath(); ctx.ellipse(14, -18, 20, 26, 0.2, 0, Math.PI * 2); ctx.fill();
    // 头
    ctx.fillStyle = '#D97B3B';
    ctx.beginPath();
    ctx.moveTo(16, -72);
    ctx.quadraticCurveTo(36, -104, 72, -84);
    ctx.quadraticCurveTo(92, -70, 82, -46);
    ctx.quadraticCurveTo(56, -28, 28, -42);
    ctx.closePath(); ctx.fill();
    // 耳朵
    ctx.beginPath();
    ctx.moveTo(28, -84); ctx.lineTo(36, -124); ctx.lineTo(54, -92); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(56, -90); ctx.lineTo(72, -126); ctx.lineTo(82, -82); ctx.closePath(); ctx.fill();
    // 眼睛
    ctx.fillStyle = '#1B1410';
    ctx.beginPath(); ctx.arc(66, -74, 4.5, 0, Math.PI * 2); ctx.fill();
    // 鼻子
    ctx.beginPath(); ctx.arc(86, -60, 5, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  // 页码
  ctx.fillStyle = 'rgba(235, 240, 245, .8)';
  ctx.font = '600 26px -apple-system, "PingFang SC", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`${i + 1} / 8`, W - 36, H - 32);

  // 下边框
  ctx.strokeStyle = 'rgba(200, 220, 232, .18)';
  ctx.lineWidth = 2;
  ctx.strokeRect(22, 22, W - 44, H - 44);
}

function makePageBlob(i) {
  const W = 800, H = 1200;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  drawPage(ctx, W, H, i);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('示例漫画绘制失败'));
    }, 'image/png');
  });
}

/** 示例漫画 CBZ（8 页） */
export async function sampleComic() {
  const files = {};
  for (let i = 0; i < 8; i++) {
    const blob = await makePageBlob(i);
    const buf = new Uint8Array(await blob.arrayBuffer());
    files[`灯与狐狸/page-${String(i + 1).padStart(2, '0')}.png`] = buf;
  }
  const zipped = zipSync(files, { level: 0 });
  return new File([zipped], '灯与狐狸.cbz', { type: 'application/zip' });
}

export const SAMPLE_TXT_NAME = '纸上的灯.txt';
export const SAMPLE_COMIC_NAME = '灯与狐狸.cbz';
export { strToU8 };
