// 在项目根目录运行 node tests/drag-performance.mjs <扩展目录> <结果.json> [multi|single] [CPU降速倍数]。
// 每个版本使用同一夹具、视口和鼠标轨迹，预热后串行跑五次。输出各轮原始结果和中位数。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { cpus, platform, release } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';
import { chatPage } from './chat-page.mjs';

const extension = resolve(process.argv[2] || 'extension');
const output = resolve(process.argv[3] || 'output/perf/drag.json');
const rounds = 5;
const viewport = {width: 1440, height: 820};
const scenario = process.argv[4] || 'multi';
assert.ok(['multi', 'single'].includes(scenario), '场景应为 multi（多轮项目）或 single（单条超长回答）');
const cpuSlowdown = Number(process.argv[5] || '1');
assert.ok(Number.isInteger(cpuSlowdown) && cpuSlowdown >= 1, 'CPU 降速倍数应为正整数');
const answerCount = scenario === 'single' ? 1 : 36;
const chapterCount = scenario === 'single' ? 155 : 8;
const path = [360, 560, 600, 400, 540, 400];
const steps = 8;
const html = scenario === 'single' ? longAnswerPage() : projectPage();
const reading = scenario === 'single'
  ? {id: '#long-heading-77', label: '项目小节 78'}
  : {id: '#heading-27-4', label: '回答 28 · 小节 5'};

/** 按真实长回答的标题、代码块数量和 DOM 规模生成独立文本，不读取任何用户会话。 */
function longAnswerPage() {
  const levels = [];
  for (let group = 0; group < 27; group++) {
    levels.push(1);
    for (let section = 0; section < (group < 6 ? 5 : 4); section++) {
      levels.push(2);
      if (group < 14 && section === 0) levels.push(3);
    }
  }
  const table = '<div style="overflow-x:auto"><table><tbody>' + Array.from({length:10}, (_, r) =>
    '<tr>' + Array.from({length:8}, (_, c) => `<td>环节 ${r+1} / 指标 ${c+1}</td>`).join('') + '</tr>'
  ).join('') + '</tbody></table></div>';
  const code = Array.from({length:13}, (_, line) =>
    `<span>const</span> <span>work${line}</span> = <span>readState</span>(<span>project</span>, ${line});`).join('\n');
  const sections = levels.map((level, index) =>
    `<h${level} id="long-heading-${index}">项目小节 ${index+1}</h${level}>
    <p>第 ${index+1} 个步骤需要核对 <strong>项目配置</strong>，记录输入参数和执行结果，以便在稍后的阶段还原测试条件。</p>
    <ul><li>根据目录定位相关实现和调用关系。</li><li>检查代码、测试结果以及日志中的状态变化。</li></ul>
    ${index % 5 === 4 ? '' : '<div data-code-block><header>JavaScript</header><pre><code>' + code + '</code></pre></div>'}
    ${index === 42 || index === 104 ? table : ''}`).join('');
  const answers = `<article data-turn="assistant"><div data-message-author-role="assistant"><div class="markdown">${sections}</div></div></article>`;
  return chatPage({answers, rightAnchored:true}).replace('</style>', '.markdown pre { line-height: 20.29px } </style>');
}

function projectPage() {
  const prose = '这段代码处理分页读取与异步写入。项目中的多个模块共享同一组数据，因此还要核对调用顺序、状态转换和异常重试的行为。';
  const table = Array.from({length: 12}, (_, row) => '<tr>' + Array.from({length: 8}, (_, col) =>
    `<td>模块 ${row + 1} / 指标 ${col + 1}</td>`).join('') + '</tr>').join('');
  const code = Array.from({length: 40}, (_, line) =>
    `<span>const</span> <span>entry${line}</span> = <span>await</span> <span>readState</span>(<span>project</span>, <span>${line}</span>);`).join('\n');
  const answers = Array.from({length: answerCount}, (_, index) => {
    const sections = Array.from({length: chapterCount}, (_, section) => {
      const level = section % 3 === 0 ? 2 : 3;
      return `<h${level} id="heading-${index}-${section}">回答 ${index + 1} · 小节 ${section + 1}</h${level}>
        <p>${prose} <strong>模块 ${section + 1}</strong> ${prose}</p>
        <ul><li>校验工作队列状态并定位数据来源。</li><li>记录成功处理的条目，允许失败后从断点继续。</li></ul>`;
    }).join('');
    return `<article data-turn="user"><div data-message-author-role="user">请继续分析项目中的第 ${index + 1} 个模块。</div></article>
      <article data-turn="assistant"><div data-message-author-role="assistant"><div class="markdown">${sections}
      <div data-code-block><header>JavaScript</header><pre><code>${code}</code></pre></div>
      <div style="overflow-x:auto"><table><tbody>${table}</tbody></table></div></div></div></article>`;
  }).join('');
  return chatPage({answers, rightAnchored: true});
}

/** 从 Chrome DevTools 的页面累计计数中取得布局和样式数据；Duration 原始单位为秒。 */
async function counters(cdp) {
  const {metrics} = await cdp.send('Performance.getMetrics');
  return Object.fromEntries(metrics.map(({name, value}) => [name, value]));
}

const rounded = value => Math.round(value * 100) / 100;

/** 独立记录一段拖动或静止期间的浏览器布局、样式和 rAF 帧间隔。 */
async function measure(page, cdp, action) {
  await page.evaluate(() => {
    const sample = {frames: [], moves: 0, inputToLayout: [], running: true};
    window.dragSample = sample;
    function frame(time) {
      if (!sample.running) return;
      sample.frames.push(time);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  });
  const before = await counters(cdp);
  const start = performance.now();
  await action();
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const after = await counters(cdp);
  const durationMs = performance.now() - start;
  const {frames, moves, inputToLayout} = await page.evaluate(() => {
    window.dragSample.running = false;
    return window.dragSample;
  });
  const gaps = frames.slice(1).map((time, i) => time - frames[i]).sort((a,b) => a-b);
  assert.ok(gaps.length > 1, '采样期间应包含多帧');
  const measurements = {
    durationMs: rounded(durationMs), moves,
    layouts: after.LayoutCount - before.LayoutCount,
    layoutMs: rounded((after.LayoutDuration - before.LayoutDuration) * 1000),
    styleRecalcs: after.RecalcStyleCount - before.RecalcStyleCount,
    styleMs: rounded((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000),
    taskMs: rounded((after.TaskDuration - before.TaskDuration) * 1000),
    frameIntervals: gaps.length, p95FrameMs: rounded(gaps[Math.ceil(gaps.length * 0.95) - 1]),
    maxFrameMs: rounded(gaps.at(-1)), framesOver25Ms: gaps.filter(value => value > 25).length,
  };
  if (cpuSlowdown > 1 && moves) {
    inputToLayout.sort((a, b) => a - b);
    assert.ok(inputToLayout.length, '应至少测到一次与真实指针目标宽度匹配的已布局尺寸');
    measurements.matchedWidths = inputToLayout.length;
    measurements.inputToLayoutP95Ms = rounded(inputToLayout[Math.ceil(inputToLayout.length * 0.95) - 1]);
  }
  return measurements;
}

const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, viewport, deviceScaleFactor: 1, reducedMotion: 'reduce',
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--disable-extensions-except=' + extension, '--load-extension=' + extension],
});
try {
  const page = context.pages()[0];
  await page.route('https://chatgpt.com/**', route => route.fulfill({contentType: 'text/html; charset=utf-8', body: html}));
  await page.goto('https://chatgpt.com/c/long-project');
  const handle = page.getByTestId('resize-handle');
  await expect(handle).toBeVisible();
  await page.evaluate(() => document.addEventListener('pointermove', event => {
    if (event.isTrusted && event.buttons === 1 && window.dragSample?.running) window.dragSample.moves++;
  }, true));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  if (cpuSlowdown > 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', {rate: cpuSlowdown});
    await page.evaluate(() => {
      const shadow = document.querySelector('#reply-outline').shadowRoot;
      const handle = shadow.querySelector('[data-testid="resize-handle"]');
      let origin;
      let pending;
      document.addEventListener('pointerdown', event => {
        if (event.composedPath().includes(handle)) {
          origin = {x: event.clientX, width: Number(handle.getAttribute('aria-valuenow'))};
          pending = null;
        }
      }, true);
      document.addEventListener('pointermove', event => {
        const sample = window.dragSample;
        if (!sample?.running || !origin || !event.isTrusted || event.buttons !== 1) return;
        pending = {sample, time: event.timeStamp, width: origin.width + Math.round(origin.x - event.clientX)};
      }, true);
      // 浏览器在自然布局后交付 ResizeObserver。只记录已达到对应目标宽度的指针移动，
      // 不主动读取布局，不将此间隔解释为绘制或显示器呈现耗时。
      new ResizeObserver(([entry]) => {
        if (pending?.sample.running && entry.borderBoxSize[0].inlineSize === pending.width) {
          pending.sample.inputToLayout.push(performance.now() - pending.time);
          pending = null;
        }
      }).observe(shadow.querySelector('[data-testid="panel"]'));
    });
  }
  const geometry = await page.locator('[data-message-author-role="assistant"]').evaluateAll(messages => ({
    headings: [1, 2, 3].map(level => messages.reduce((n, message) => n + message.querySelectorAll('h' + level).length, 0)),
    codeBlocks: messages.reduce((n, message) => n + message.querySelectorAll('pre').length, 0),
    answerElements: messages.reduce((n, message) => n + message.querySelectorAll('*').length, 0),
    totalAnswerHeight: Math.round(messages.reduce((sum, message) => sum + message.getBoundingClientRect().height, 0)),
  }));
  const results = [];
  const moveTo = async (sequence, count) => {
    const box = await handle.boundingBox();
    const width = Number(await handle.getAttribute('aria-valuenow'));
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (const target of sequence) await page.mouse.move(x + width - target, y, {steps: count});
    await page.mouse.up();
  };
  for (let i = 0; i <= rounds; i++) {
    if (i) await moveTo([280], 1);
    await expect(handle).toHaveAttribute('aria-valuenow','280');
    await page.locator(reading.id).evaluate(el => el.scrollIntoView());
    await expect(page.getByRole('treeitem', {name: reading.label, exact:true})).toBeVisible();
    await delay(350);
    const idle = await measure(page, cdp, () => delay(650));
    const drag = await measure(page, cdp, () => moveTo(path, steps));
    await expect(handle).toHaveAttribute('aria-valuenow','400');
    assert.ok(drag.moves >= 10, '拖动必须经过足够多次真实指针事件');
    if (i) results.push({idle, drag});
    console.log(JSON.stringify({round:i, drag, idle}));
  }
  const median = phase => Object.fromEntries(Object.keys(results[0][phase]).map(key => {
    const values = results.map(item => item[phase][key]).sort((a,b) => a-b);
    return [key, values[Math.floor(values.length / 2)]];
  }));
  const signature = createHash('sha256');
  for (const file of (await readdir(extension)).sort()) {
    if (/\.(?:js|css|json)$/.test(file)) signature.update(file).update(await readFile(join(extension, file)));
  }
  const report = {
    browser: context.browser().version(), platform: platform() + ' ' + release(), cpu: cpus()[0].model, viewport,
    extensionSha256: signature.digest('hex'), fixtureSha256: createHash('sha256').update(html).digest('hex'),
    scenario, cpuSlowdown, geometry, answers: answerCount, headingsPerAnswer: chapterCount,
    elements: await page.locator('body').evaluate(el => el.querySelectorAll('*').length),
    path, stepsPerSegment: steps, warmups: 1, rounds, results, median: {idle: median('idle'), drag: median('drag')},
  };
  await mkdir(dirname(output), {recursive:true});
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({output, elements:report.elements, median:report.median}));
} finally {
  await context.close();
}
