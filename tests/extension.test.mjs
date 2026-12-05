import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium } from 'playwright';
import { expect } from 'playwright/test';
import { chatPage, firstAnswer, nativeChatHeader, noHeadings, searchAnswer, sharePage, shellPage, virtualizedChatPage, welcomeArea } from './chat-page.mjs';

const channel = process.env.REPLY_OUTLINE_BROWSER || 'chromium';
const extension = fileURLToPath(new URL('../extension', import.meta.url));
const screenshots = new URL(`../output/playwright/${channel}/`, import.meta.url);
const url = 'https://chatgpt.com/c/outline-test';
const desktop = { width: 1440, height: 820 };

/** 用临时配置真实加载扩展。页面内容通过路由拦截提供，扩展脚本仍由浏览器按 manifest 注入。 */
async function openChat(t, options = {}) {
  const bundled = channel === 'chromium';
  const context = await chromium.launchPersistentContext('', {
    channel, headless: true, viewport: options.viewport ?? desktop, deviceScaleFactor: options.deviceScaleFactor ?? 1,
    reducedMotion: 'reduce',
    ignoreDefaultArgs: ['--disable-extensions'],
    args: bundled ? ['--disable-extensions-except=' + extension, '--load-extension=' + extension]
      : ['--enable-unsafe-extension-debugging'],
  });
  t.after(() => context.close());
  if (!bundled) {
    const cdp = await context.browser().newBrowserCDPSession();
    try {
      const { id } = await cdp.send('Extensions.loadUnpacked', { path: extension });
      assert.ok(id, '浏览器应当返回已安装扩展的标识');
    } finally {
      await cdp.detach();
    }
  }
  const page = context.pages()[0];
  await page.route('https://chatgpt.com/**', route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: options.html ?? (options.publicGrid ? sharePage(options.answers) : chatPage(options)),
  }));
  await page.goto(options.url ?? url);
  await page.locator('#reply-outline').waitFor({state:'attached'});
  return page;
}

const panel = page => page.getByTestId('panel');
const row = (page, name) => panel(page).getByRole('treeitem', {name, exact:true});
const current = page => panel(page).locator('[role="treeitem"][aria-current="location"]');
const resizeHandle = page => page.getByRole('separator', {name: '调整大纲宽度'});
const roundSelector = page => page.getByTestId('round-selector');
const roundMenu = page => page.getByTestId('round-menu');
const roundOptions = page => roundMenu(page).getByRole('menuitemradio');

/** 普通会话有嵌套的轮次和角色标记，消息正文与原生操作按钮分别渲染。 */
const question = text => `<article data-turn="user"><div data-message-author-role="user">
  <div class="whitespace-pre-wrap">${text}</div><button>编辑消息</button></div></article>`;
const shortAnswer = title => `<article data-turn="assistant"><div data-message-author-role="assistant">
  <div class="markdown"><h2>${title}</h2></div></div></article>`;

/** 在手柄中点按下真实鼠标，返回按起始位置计算的移动操作。正值代表向左拉宽。 */
async function startResize(page) {
  const handle = resizeHandle(page);
  await expect(handle).toBeVisible();
  const bounds = await handle.boundingBox();
  const x = Math.round(bounds.x + bounds.width / 2);
  const y = Math.round(bounds.y + bounds.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  return delta => page.mouse.move(x - delta, y, {steps: 4});
}

/** 同时检查实际 CSS 像素与辅助技术读到的值，确保拖动中二者也同步更新。 */
async function expectWidth(page, width) {
  await expect.poll(() => panel(page).evaluate(el => Math.round(el.getBoundingClientRect().width))).toBe(width);
  await expect(resizeHandle(page)).toHaveAttribute('aria-valuenow', String(width));
}
async function depth(page, value) {
  await page.getByTestId('depth').click();
  await page.locator(`[role="menuitemradio"][data-depth="${value}"]`).click();
}

/** 读取浏览器实际排版，核对菜单顶边与按钮下边、两者右边缘分别重合，并检查整个菜单都在面板内。 */
async function expectDepthMenuAtButton(page) {
  const menu = page.getByRole('menu', {name:'显示层级'});
  await expect(menu).toBeVisible();
  const [trigger, popup, sidebar] = await Promise.all([page.getByTestId('depth'), menu, panel(page)].map(el => el.boundingBox()));
  assert.equal(popup.y, trigger.y + trigger.height, '层级菜单应紧贴触发按钮下边缘');
  assert.equal(popup.x + popup.width, trigger.x + trigger.width, '层级菜单应与触发按钮右边缘对齐');
  assert.ok(popup.x >= sidebar.x && popup.x + popup.width <= sidebar.x + sidebar.width
    && popup.y >= sidebar.y && popup.y + popup.height <= sidebar.y + sidebar.height, '层级菜单应完整位于面板内');
  return {sidebar, popup};
}

async function screenshot(page, name) {
  await mkdir(screenshots, { recursive: true });
  await page.screenshot({path: fileURLToPath(new URL(name + '.png', screenshots))});
}

/** 检查唯一的可访问入口与原生分享按钮之间的间距、垂直中心和屏幕边界。 */
async function expectBesideShare(page) {
  const launcher = page.getByTestId('launcher');
  await expect(launcher).toHaveCount(1);
  await expect(page.getByRole('button', {name:'展开大纲', exact:true})).toHaveCount(1);
  await expect.poll(() => launcher.evaluate(el => {
    const share = document.querySelector('header.top .native-share').getBoundingClientRect();
    const entry = el.getBoundingClientRect();
    const gap = entry.left - share.right;
    const centers = Math.abs((entry.top + entry.height / 2) - (share.top + share.height / 2));
    return gap >= 0 && gap <= 16 && centers <= 2 && entry.right <= document.documentElement.clientWidth + 1;
  })).toBe(true);
}

/** 比较浏览器实际绘制的侧栏图标，包括方框形状、像素尺寸与箭头朝向。 */
async function sidebarIcon(button) {
  return button.locator('svg').evaluate(svg => {
    const size = svg.getBoundingClientRect();
    const arrow = svg.querySelector('path:last-of-type');
    const length = arrow.getTotalLength();
    const point = ratio => arrow.getPointAtLength(length * ratio).matrixTransform(arrow.getScreenCTM());
    const direction = Math.sign(point(0.5).x - (point(0).x + point(1).x) / 2);
    return {
      size: [size.width, size.height], viewBox: svg.getAttribute('viewBox'),
      frame: svg.querySelector('rect')?.outerHTML, direction,
    };
  });
}

for (const [name, viewport] of [['宽屏', desktop], ['窄屏', {width:430, height:820}]]) {
  test(`${name}收起时大纲紧邻分享右侧，原生分享及更多按钮仍可独立操作`, async t => {
    const page = await openChat(t, {toolbar:true, viewport});
    const launcher = page.getByTestId('launcher');
    const actions = page.locator('.native-actions');
    const share = actions.getByRole('button', {name:'分享', exact:true});
    const more = actions.getByRole('button', {name:'更多选项', exact:true});
    await page.evaluate(() => {
      document.addEventListener('click', event => {
        if (event.target.closest('.native-share')) {
          const dialog = document.createElement('dialog');
          dialog.innerHTML = '<p>分享当前对话</p><button>关闭</button>';
          dialog.querySelector('button').onclick = () => dialog.remove();
          document.body.append(dialog);
          dialog.showModal();
        }
        if (event.target.closest('.native-more')) document.body.dataset.moreClicked = 'true';
      });
    });
    if (name === '窄屏') {
      await expectBesideShare(page);
      await launcher.click();
    }
    await expect(panel(page)).toBeVisible();
    const title = panel(page).getByRole('heading', {name:'大纲', exact:true});
    await expect(title).toBeVisible();
    await expect(title.locator('svg')).toHaveCount(0);
    const closeIcon = await sidebarIcon(page.getByTestId('collapse'));
    const closeButton = await page.getByTestId('collapse').boundingBox();
    const original = await actions.boundingBox();
    await page.getByTestId('collapse').click();
    await expectBesideShare(page);
    await expect(launcher).toHaveText('', {useInnerText:true});
    const openIcon = await sidebarIcon(launcher);
    const openButton = await launcher.boundingBox();
    assert.ok(openIcon.frame, '展开按钮应使用侧栏方框');
    assert.deepEqual([closeButton.width, closeButton.height], [27, 27]);
    assert.deepEqual([openButton.width, openButton.height], [27, 27]);
    assert.deepEqual(openIcon.size, [16, 16]);
    assert.deepEqual(openIcon.size, closeIcon.size);
    assert.equal(openIcon.viewBox, closeIcon.viewBox);
    assert.equal(openIcon.frame, closeIcon.frame);
    assert.equal(closeIcon.direction, 1, '收起侧栏箭头朝右');
    assert.equal(openIcon.direction, -1, '展开侧栏箭头朝左');
    const [shareBox, entryBox] = await Promise.all([share.boundingBox(), launcher.boundingBox()]);
    t.diagnostic(`分享至大纲间距 ${entryBox.x - (shareBox.x + shareBox.width)}px，行中心差 ${entryBox.y + entryBox.height / 2 - (shareBox.y + shareBox.height / 2)}px`);
    await page.mouse.move(35, 65);
    await screenshot(page, name === '宽屏' ? 'launcher-beside-share' : 'launcher-beside-share-narrow');
    await more.click();
    await expect(page.locator('body')).toHaveAttribute('data-more-clicked', 'true');
    await share.click();
    await expect(page.getByRole('dialog')).toContainText('分享当前对话');
    await page.getByRole('button', {name:'关闭', exact:true}).click();
    await expectBesideShare(page);
    await launcher.click();
    await expect(panel(page)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(launcher).toBeHidden();
    await expect.poll(() => actions.evaluate(el => el.getBoundingClientRect().width)).toBe(original.width);
    await expect.poll(() => actions.evaluate(el => el.getBoundingClientRect().right)).toBe(original.x + original.width);
  });
}

test('SPA 更换顶栏、暂时移除分享和延迟挂载时，唯一大纲入口都能打开', async t => {
  const page = await openChat(t, {toolbar:true});
  const launcher = page.getByTestId('launcher');
  await page.getByTestId('collapse').click();
  await expectBesideShare(page);
  // 先换成保留旧版 testid、使用英文按钮名的顶栏，然后移除整个分享触发器。
  await page.locator('header.top').evaluate((el, html) => {
    history.pushState({}, '', '/c/toolbar-replaced');
    el.outerHTML = html;
  }, nativeChatHeader({legacy:true}));
  await expectBesideShare(page);
  await launcher.click();
  await expect(panel(page)).toBeVisible();
  await page.getByTestId('collapse').click();
  await expectBesideShare(page);
  await page.locator('header.top .share-trigger').evaluate(el => el.remove());
  await expect(launcher).toHaveCount(1);
  await expect(launcher).toBeVisible();
  await expect.poll(() => page.locator('#reply-outline').evaluate(el => el.closest('header.top') === null)).toBe(true);
  await launcher.click();
  await expect(panel(page)).toBeVisible();
  await page.getByTestId('collapse').click();
  // 会话切换后顶栏先出现，按钮可能随后才由页面挂载。
  await page.locator('header.top').evaluate((el, html) => { el.outerHTML = html; }, nativeChatHeader({share:false}));
  await expect(launcher).toBeVisible();
  await expect(page.locator('.native-share')).toHaveCount(0);
  await page.locator('.native-actions').evaluate((el, html) => {
    const template = document.createElement('template');
    template.innerHTML = html;
    // 有些顶栏只渲染分享一个原生操作，仍需给大纲留出同一行的位置。
    el.replaceChildren(template.content.querySelector('.share-trigger'));
  }, nativeChatHeader());
  await expectBesideShare(page);
  await launcher.click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#reply-outline')).toHaveCount(1);
});

test('当前回答可见标题、真实树深与所有显示层级', async t => {
  const page = await openChat(t);
  const rows = panel(page).getByRole('treeitem');
  await expect(rows).toHaveCount(4);
  assert.deepEqual(await rows.evaluateAll(items => items.map(item => item.getAttribute('aria-label'))),
    ['扩展的工作原理', '内容脚本', '开发示例', '开发示例']);
  await expect(row(page,'内容脚本')).toHaveAttribute('aria-level','2');
  await screenshot(page, 'desktop');
  await page.getByTestId('depth').click();
  await expect(page.getByRole('menuitemradio')).toHaveCount(7);
  const {sidebar, popup} = await expectDepthMenuAtButton(page);
  await screenshot(page, 'depth-menu');
  if (channel === 'chrome') {
    // 只放大最终截图，保留页面原来的设备像素比和布局尺寸。
    const cdp = await page.context().newCDPSession(page);
    try {
      const clip = {x:sidebar.x - 8, y:sidebar.y, width:sidebar.width + 8, height:popup.y + popup.height - sidebar.y + 8, scale:2};
      const {data} = await cdp.send('Page.captureScreenshot', {format:'png', clip});
      await writeFile(new URL('depth-anchor.png', screenshots), Buffer.from(data, 'base64'));
    } finally { await cdp.detach(); }
  }
  await page.keyboard.press('Escape');
  for (const [value, count] of [[1,3],[2,4],[3,5],[4,5],[5,5],[6,5],[0,5]]) {
    await depth(page, value);
    await expect(rows).toHaveCount(count);
  }
  await expect(row(page,'隔离环境')).toHaveAttribute('aria-level','3');
  await row(page,'扩展的工作原理').getByTestId('toggle').click();
  await expect(rows).toHaveCount(3);
  await depth(page, 0);
  await expect(rows).toHaveCount(5);
});

test('大纲仅收录正文标题，整张交互图及后续加载的图题均不改变章节树', async t => {
  // 站点用同一种 title 组件渲染章节、交互卡片图题和演示数值，标签名本身无法区分。
  const answers = `<article data-turn="assistant"><div data-message-author-role="assistant"><div data-response-body>
    <div data-dil-response>
      <h1 data-d-component="title">指针</h1><h2 data-d-component="title" data-d-size="lg">11.5 指针算术</h2>
      <div data-d-component="card"><h3 data-d-component="title">交互式 8 位寄存器操作</h3>
        <div data-d-component="row"><h1 data-d-component="title" data-d-size="2xl" data-d-tabular-nums="true"><strong>0x</strong><strong>A5</strong></h1><p>寄存器值</p></div></div>
      <div data-d-component="card"><h3 data-d-component="title">指针算术示意</h3>
        <div data-d-component="grid">${['0x1004', '20'].map(value => `<div data-d-component="grid-item">
          <span data-d-component="caption" data-d-size="lg">读数</span>
          <h1 data-d-component="title" data-d-size="xl" data-d-tabular-nums="true">${value}</h1></div>`).join('')}</div></div>
      <h2 id="null-pointer" data-d-component="title" data-d-size="lg">11.6 空指针与无效指针</h2>
      <div data-d-component="box"><h3 data-d-component="title">整数 0x12345678 的内存表示</h3>
        <div data-d-component="box"><div data-d-component="grid"><div data-d-component="grid-item"><div data-d-component="box">
          <h2 data-d-component="title" data-d-size="lg" data-d-tabular-nums="true">78</h2></div></div></div></div></div>
      <div data-d-component="box"><div data-d-component="grid"><div data-d-component="grid-item"><div data-d-component="box">
        <div data-d-component="box"><h2 data-d-component="title" data-d-size="lg">H</h2></div>
        <span data-d-component="caption" data-d-size="lg">[0]</span></div></div>
        <div data-d-component="grid-item"><h3 data-d-component="title">内存布局</h3></div></div></div>
      <section><div><h3 data-d-component="title">指针示意</h3></div></section><h2 data-d-component="title" data-d-size="lg">20</h2>
    </div><figure><figcaption><h3>字节布局图</h3></figcaption></figure><h3><code>0x1004</code></h3>
  </div></div></article>`;
  const page = await openChat(t, {answers});
  await depth(page, 0);
  const rows = panel(page).getByRole('treeitem');
  assert.deepEqual(await rows.evaluateAll(items => items.map(item =>
    [item.getAttribute('aria-label'), Number(item.getAttribute('aria-level'))])), [
    ['指针', 1], ['11.5 指针算术', 2], ['11.6 空指针与无效指针', 2], ['指针示意', 3], ['20', 2], ['0x1004', 3],
  ]);
  // 图内和正文同时流式追加标题，以新正文出现为准，确认大纲已消费本轮更新。
  await page.locator('[data-response-body]').evaluate(body => {
    body.querySelector('[data-d-component="card"]').insertAdjacentHTML('beforeend',
      '<h3 data-d-component="title">更新后的寄存器</h3><h1 data-d-component="title">0xFF</h1>');
    body.insertAdjacentHTML('beforeend', '<h2>11.7 小结</h2>');
  });
  await expect(row(page, '11.7 小结')).toHaveAttribute('aria-level', '2');
  await expect(rows).toHaveCount(7);
  await expect(row(page, '更新后的寄存器')).toHaveCount(0);
  await expect(row(page, '0xFF')).toHaveCount(0);
  await row(page, '11.6 空指针与无效指针').getByTestId('label').click();
  await expect(current(page)).toHaveAttribute('aria-label', '11.6 空指针与无效指针');
  await expect.poll(() => page.locator('#null-pointer').evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(260);
});

test('轮次按提问顺序显示，同名提问可分别定位，页尾短回答在手动滚动后恢复跟随', async t => {
  const questions = ['如何理解浏览器扩展的工作原理？', '内容脚本怎样读取页面？', '扩展之间如何传递消息？'];
  const answers = question(questions[0]) + firstAnswer + question(questions[1]) + shortAnswer('访问页面元素')
    + question(questions[2]) + shortAnswer('发送和接收消息');
  // 最后两条很短且没有页尾占位，二者不能同时各自滚到阅读线。
  const html = chatPage({answers}).replace('</head>', '<style>#thread{padding-bottom:16px}</style></head>');
  const page = await openChat(t, {html, deviceScaleFactor:2});
  const button = roundSelector(page);
  const options = roundOptions(page);
  await expect(button).toContainText(questions[0]);
  await button.click();
  await expect(options).toHaveCount(3);
  await expect(options).toContainText(questions);
  await expect(options.nth(0)).toHaveAttribute('aria-checked', 'true');
  if (channel === 'chrome') {
    const box = await panel(page).boundingBox();
    await mkdir(screenshots, {recursive:true});
    await page.screenshot({path:fileURLToPath(new URL('round-selector.png', screenshots)),
      clip:{x:Math.floor(box.x) - 16, y:box.y, width:Math.ceil(box.width) + 16, height:350}});
  }
  // 已打开的菜单也需要响应提问文本变化。相同提问按轮号、DOM 和实际回答区分。
  await page.locator('.whitespace-pre-wrap').nth(2).evaluate((el, text) => { el.textContent = text; }, questions[1]);
  await expect(options.nth(2)).toContainText(questions[1]);
  await options.nth(1).click();
  await expect(row(page, '访问页面元素')).toBeVisible();
  const main = page.locator('main:visible');
  await expect.poll(() => main.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(3);
  assert.ok((await page.getByRole('heading', {name:'访问页面元素'}).boundingBox()).y > 180);
  await page.locator('.markdown').nth(1).evaluate(el => el.insertAdjacentHTML('beforeend','<h3>流式更新</h3>'));
  await expect(row(page, '流式更新')).toBeVisible();
  await button.click();
  await expect(options.nth(1)).toHaveAttribute('aria-checked', 'true');
  await options.nth(2).click();
  await expect(row(page, '发送和接收消息')).toBeVisible();
  await button.click();
  await options.nth(1).click();
  await expect(row(page, '访问页面元素')).toBeVisible();
  // 使用真实滚轮验证解除手动选择，回到页首及页尾时菜单和目录应再次同步。
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -3000);
  await expect(button).toContainText(questions[0]);
  await expect(row(page, '扩展的工作原理')).toBeVisible();
  await page.mouse.wheel(0, 3000);
  await expect(row(page, '发送和接收消息')).toBeVisible();
  await button.click();
  await expect(options.nth(2)).toHaveAttribute('aria-checked', 'true');
});

test('项目轮次读取提问气泡、纯附件和待回答状态，隐藏分支及重新生成不会增加轮数', async t => {
  // 项目页同一提问附近有复制控件和附件。data-accepted-prompt-id 和气泡都是站点的嵌套标记。
  const prompt = (id, body) => `<div data-chatgpt-search-unit-key="${id}:user" data-accepted-prompt-id="${id}">
    <div data-content-search-unit-key="${id}"><div>${body}</div></div><div data-markdown-copy>复制文本</div></div>`;
  const response = (id, title) => `<div id="${id}" data-chatgpt-search-unit-key="${id}:assistant"><div data-response-body><h2>${title}</h2></div></div>`;
  const bubble = '<div data-user-message-bubble data-user-message-has-prompt>总结项目进度</div>';
  const answers = prompt('p1', bubble) + response('a1','项目进度') +
    '<div hidden>' + prompt('old-branch', bubble) + response('old-a', '旧分支') + '</div>' +
    prompt('p2','<div data-testid="file-attachment"><button>资料.pdf</button></div>') + response('a2','附件分析') +
    prompt('p3','<div data-user-message-bubble data-user-message-has-prompt>补充实施步骤</div>');
  const page = await openChat(t, {answers});
  const button = roundSelector(page);
  const options = roundOptions(page);
  await button.click();
  await expect(options).toHaveCount(3);
  await expect(options).toContainText(['总结项目进度', '附件提问', '补充实施步骤']);
  await expect(roundMenu(page)).not.toContainText('复制文本');
  await expect(roundMenu(page)).not.toContainText('资料.pdf');
  await expect(options.last()).toBeDisabled();
  await expect(options.last()).toContainText('等待回答');
  await options.nth(1).click();
  await expect(row(page, '附件分析')).toBeVisible();
  await page.locator('#a2').evaluate((el, html) => { el.outerHTML = html; }, response('a2-new', '附件分析修订版'));
  await expect(row(page, '附件分析修订版')).toBeVisible();
  await button.click();
  await expect(options.nth(1)).toHaveAttribute('aria-checked', 'true');
  await page.locator('#thread').evaluate((el, html) => el.insertAdjacentHTML('beforeend', html), response('a3','实施清单'));
  await expect(options.last()).toBeEnabled();
  await expect(options.last()).not.toHaveAccessibleName(/等待回答/);
  await options.last().click();
  await expect(row(page, '实施清单')).toBeVisible();
  await button.click();
  await expect(options).toHaveCount(3);
  await expect(options.last()).toHaveAttribute('aria-checked', 'true');
  // 全部消息都放得下一屏时，末轮待答同样是当前状态，无须先让用户产生一次滚动。
  await page.keyboard.press('Escape');
  await page.locator('#thread').evaluate((el, html) => {
    history.pushState({}, '', '/c/short-pending');
    el.style.paddingBottom = '0';
    el.innerHTML = html;
  }, prompt('p1', bubble) + response('a1','上一次回答') + prompt('p2','<div data-user-message-bubble>还有问题</div>'));
  const main = page.locator('main:visible');
  assert.equal(await main.evaluate(el => el.scrollHeight - el.clientHeight), 0);
  await expect(button).toHaveAccessibleName(/还有问题.*等待回答/);
  await expect(page.getByTestId('empty')).toHaveText('等待回答');
});

test('虚拟轮次补齐历史后恢复阅读、跳到未挂载的同名提问并排除旧分支', async t => {
  const page = await openChat(t, {html:virtualizedChatPage()});
  const button = roundSelector(page);
  const options = roundOptions(page);
  const historyAction = page.getByTestId('round-history-action');
  const scrollRoot = page.locator('[data-app-action-timeline-scroll]');
  const originalTop = await scrollRoot.evaluate(el => el.scrollTop);
  assert.ok(originalTop > 7000, '夹具应从长会话页尾开始');
  await expect(row(page, '历史回答 30')).toBeVisible();
  await expect(button).toContainText('历史提问 30');
  await expect(button).not.toContainText(/第\s*\d+\s*轮/);
  await button.click();
  await expect(options).toHaveCount(5);
  await expect(options.first()).toContainText('历史提问 26');
  await expect(options.first()).not.toContainText(/第\s*\d+\s*轮/);
  await expect(options.last()).not.toContainText(/第\s*\d+\s*轮/);
  await expect(historyAction).toHaveAccessibleName('加载历史轮次');
  await historyAction.click();

  await expect(options).toHaveCount(30, {timeout:15000});
  await expect(historyAction).toBeHidden();
  await expect.poll(() => scrollRoot.evaluate(el => el.scrollTop)).toBe(originalTop);
  await expect(row(page, '历史回答 30')).toBeVisible();
  await expect(options.first()).toContainText('第 1 轮 · 历史提问 1');
  await expect(options.nth(1)).toContainText('第 2 轮 · 相同的历史提问');
  await expect(options.nth(28)).toContainText('第 29 轮 · 相同的历史提问');
  await expect(options.last()).toContainText('第 30 轮 · 历史提问 30');
  await expect(options.last()).toHaveAttribute('aria-checked', 'true');

  await expect(page.locator('#fixture-answer-2')).toHaveCount(0);
  await options.nth(1).click();
  await expect(row(page, '历史回答 2')).toBeVisible();
  await expect(page.locator('#fixture-answer-2 h2')).toBeInViewport();
  await expect(button).toContainText('第 2 轮 · 相同的历史提问');
  await button.click();
  await expect(options).toHaveCount(30);
  await expect(options.nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(options.nth(28)).toHaveAttribute('aria-checked', 'false');

  // 同一会话地址更换尾部提问及回答；菜单不得保留旧分支的历史记录。
  await scrollRoot.evaluate(el => el.scrollTop = el.scrollHeight);
  await expect(row(page, '历史回答 30')).toBeVisible();
  await page.evaluate(() => window.replaceFixtureBranch());
  await expect(row(page, '分支回答 30')).toBeVisible();
  await expect(options.last()).toContainText('分支提问 30');
  await expect(roundMenu(page)).not.toContainText('历史提问 30');

  // 新会话可继承同一批提问标识。沿用当前滚动窗口，验证缓存按会话重置。
  await page.evaluate(() => {
    history.pushState({}, '', '/c/another-virtualized-thread');
    window.replaceFixtureBranch();
  });
  await expect(options).toHaveCount(5);
  await expect(options.last()).toContainText('分支提问 30');
  await expect(button).not.toContainText(/第\s*\d+\s*轮/);
  await expect(historyAction).toHaveAccessibleName('加载历史轮次');
});

test('虚拟时间线提前到达页尾时保留已确认的后续轮次', async t => {
  const page = await openChat(t, {html:virtualizedChatPage()});
  const scrollRoot = page.locator('[data-app-action-timeline-scroll]');
  const historyAction = page.getByTestId('round-history-action');
  const options = roundOptions(page);
  await roundSelector(page).click();
  await historyAction.click();
  await expect(options).toHaveCount(30, {timeout:15000});
  await expect(historyAction).toBeHidden();

  await page.evaluate(() => window.setFixtureWindowEnd(25));
  await expect.poll(() => scrollRoot.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(2);
  await expect(page.locator('[data-virtualized-turns-below]')).toHaveCount(0);
  await expect(row(page, '历史回答 25')).toBeVisible();
  await expect(page.locator('#fixture-answer-30')).toHaveCount(0);
  await expect(options).toHaveCount(30);
  await expect(options.last()).toContainText('第 30 轮 · 历史提问 30');
  await expect(historyAction).toHaveAccessibleName('加载历史轮次');

  await historyAction.click();
  await expect(page.getByTestId('round-history-status')).toContainText('历史轮次未补齐', {timeout:15000});
  await expect(options).toHaveCount(30);
  await expect(options.last()).toContainText('第 30 轮 · 历史提问 30');

  await page.evaluate(() => window.setFixtureWindowEnd());
  await expect(page.locator('#fixture-answer-30')).toHaveCount(0);
  await options.last().click();
  await expect(row(page, '历史回答 30')).toBeVisible();
  await expect(page.locator('#fixture-answer-30 h2')).toBeInViewport();
  await expect(roundSelector(page)).toContainText('第 30 轮 · 历史提问 30');
});

test('虚拟时间线取消加载会恢复阅读位置，存在无重叠缺口时仍不编号', async t => {
  const page = await openChat(t, {html:virtualizedChatPage({gap:true})});
  const scrollRoot = page.locator('[data-app-action-timeline-scroll]');
  const originalTop = await scrollRoot.evaluate(el => el.scrollTop);
  const historyAction = page.getByTestId('round-history-action');
  const status = page.getByTestId('round-history-status');
  const options = roundOptions(page);
  await roundSelector(page).click();
  await historyAction.click();
  await expect(status).toContainText('正在加载历史轮次');
  await expect(historyAction).toHaveAccessibleName('取消加载');
  await historyAction.click();
  await expect(historyAction).toHaveAccessibleName('加载历史轮次');
  await expect.poll(() => scrollRoot.evaluate(el => el.scrollTop)).toBe(originalTop);
  await expect(options.last()).toContainText('历史提问 30');
  await expect(options.last()).not.toContainText(/第\s*\d+\s*轮/);

  await historyAction.click();
  await expect(status).toContainText('历史轮次未补齐', {timeout:15000});
  await expect(historyAction).toHaveAccessibleName('加载历史轮次');
  await expect.poll(() => scrollRoot.evaluate(el => el.scrollTop)).toBe(originalTop);
  await expect(options.last()).toContainText('历史提问 30');
  await expect(options.last()).not.toContainText(/第\s*\d+\s*轮/);
});

test('虚拟时间线中仅一轮保留占位时不把前后轮次合成完整历史', async t => {
  const page = await openChat(t, {html:virtualizedChatPage({missingRound:15})});
  const scrollRoot = page.locator('[data-app-action-timeline-scroll]');
  const originalTop = await scrollRoot.evaluate(el => el.scrollTop);
  const historyAction = page.getByTestId('round-history-action');
  await roundSelector(page).click();
  await historyAction.click();
  await expect(page.getByTestId('round-history-status')).toContainText('历史轮次未补齐', {timeout:15000});
  await expect.poll(() => scrollRoot.evaluate(el => el.scrollTop)).toBe(originalTop);
  await expect(roundOptions(page)).toHaveCount(5);
  await expect(roundMenu(page)).not.toContainText(/第\s*\d+\s*轮/);
});

test('200px 面板的长提问菜单支持键盘并与层级菜单互斥，Esc 先关菜单', async t => {
  const long = '需要分别核对每一条消息对应的回答及其在页面中的阅读位置，'.repeat(5);
  const answers = question('初步安排') + shortAnswer('准备工作') + question(long) + shortAnswer('逐项核对') + question('未回答的提问');
  const page = await openChat(t, {answers, viewport:{width:430,height:760}});
  await page.getByTestId('launcher').click();
  const move = await startResize(page);
  await move(-150);
  await page.mouse.up();
  await expectWidth(page, 200);
  const button = roundSelector(page);
  const menu = roundMenu(page);
  const options = roundOptions(page);
  const levels = page.getByTestId('depth');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(options.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(options.nth(1)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('title', new RegExp(long));
  await expect(row(page, '逐项核对')).toBeVisible();
  await button.click();
  const box = await panel(page).boundingBox();
  for (const item of [button, menu, options.nth(1)]) {
    const bounds = await item.boundingBox();
    assert.ok(bounds.x >= box.x - 1 && bounds.x + bounds.width <= box.x + box.width + 1, '轮次控件应留在 200px 面板内');
  }
  await levels.click();
  await expect(menu).toBeHidden();
  await expectDepthMenuAtButton(page);
  // 菜单位于层级按钮下方，会遮住部分提问文字，轮次按钮最右侧的箭头仍应可点击。
  await button.locator('svg').click();
  await expect(menu).toBeVisible();
  await expect(page.getByRole('menu', {name:'显示层级'})).toBeHidden();
  await page.keyboard.press('Home');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(button).toBeFocused();
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('launcher')).toBeVisible();
});

test('新会话从欢迎页进入等待回答、流式大纲，再返回首页清除旧目录', async t => {
  const page = await openChat(t, {url:'https://chatgpt.com/', html:shellPage({home:true})});
  const message = page.getByTestId('empty');
  const rows = panel(page).getByRole('treeitem');
  await expect(panel(page)).toBeVisible();
  await expect(message).toHaveText('等待回答');
  await expect(roundSelector(page)).toBeHidden();
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole('heading', {name:'今天有什么可以帮你？'})).toBeVisible();
  await screenshot(page, 'new-chat-waiting');
  await page.getByTestId('depth').click();
  await expectDepthMenuAtButton(page);
  await page.keyboard.press('Escape');

  // 让夹具通过原生表单从首页进入会话，先渲染用户消息，再分批追加助手正文。
  await page.getByRole('textbox', {name:'消息'}).fill('请总结今天的讨论');
  await page.locator('#welcome form').evaluate(form => form.addEventListener('submit', event => {
    event.preventDefault();
    const timeline = document.createElement('section');
    timeline.dataset.appActionTimelineScroll = '';
    timeline.id = 'timeline';
    timeline.innerHTML = '<article data-turn="user"><div data-message-author-role="user"><h2></h2></div></article>';
    timeline.querySelector('h2').textContent = form.querySelector('[role=textbox]').textContent;
    history.pushState({}, '', '/c/first-answer');
    const footer = document.createElement('footer');
    footer.append(form.cloneNode(true));
    document.querySelector('#welcome').replaceWith(timeline, footer);
  }, {once:true}));
  await page.getByRole('button', {name:'发送', exact:true}).click();
  await expect(page).toHaveURL('https://chatgpt.com/c/first-answer');
  await expect(page.locator('[data-turn="user"] h2')).toHaveText('请总结今天的讨论');
  // 给内容脚本一次完整的刷新窗口，验证在只有用户消息时仍保持等待状态。
  await page.waitForTimeout(180);
  await expect(message).toHaveText('等待回答');
  await roundSelector(page).click();
  await expect(roundOptions(page)).toHaveCount(1);
  await expect(roundOptions(page).first()).toContainText('请总结今天的讨论');
  await expect(roundOptions(page).first()).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(rows).toHaveCount(0);
  await page.locator('#timeline').evaluate(el => el.insertAdjacentHTML('beforeend',
    '<article data-turn="assistant"><div data-message-author-role="assistant"><div class="markdown"><p>正在整理讨论内容。</p></div></div></article>'));
  await expect(message).toHaveText('这条回答没有标题');
  await expect(rows).toHaveCount(0);
  await page.locator('.markdown').evaluate(el => el.insertAdjacentHTML('beforeend', '<h2 id="streaming">讨</h2>'));
  await expect(row(page, '讨')).toBeVisible();
  await page.locator('#streaming').evaluate(el => el.firstChild.appendData('论结果'));
  await expect(row(page, '讨论结果')).toBeVisible();
  await expect(rows).toHaveCount(1);

  await page.evaluate(html => {
    history.pushState({}, '', '/');
    document.querySelector('[data-request-input-activity-root]').innerHTML = html;
  }, welcomeArea);
  await expect(message).toHaveText('等待回答');
  await expect(roundSelector(page)).toBeHidden();
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#reply-outline')).toHaveCount(1);
  await page.evaluate(() => {
    history.pushState({}, '', '/gpts');
    document.querySelector('main').innerHTML = '<h1>探索 GPT</h1><form role="search"><input aria-label="搜索 GPT"></form>';
  });
  await expect(page.locator('#reply-outline')).toHaveCount(0);
  // 同一个根地址也可能是站点验证页。仅有 role=main 和标题不应被识别为新会话。
  await page.evaluate(() => {
    history.pushState({}, '', '/');
    document.body.innerHTML = '<div role="main"><h1>验证浏览器</h1></div>';
  });
  await page.waitForTimeout(180);
  await expect(page.locator('#reply-outline')).toHaveCount(0);
  // 站点先挂载应用外壳和初始 textarea，再把输入框替换为可编辑的 composer 表单。
  await page.evaluate(html => {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    parsed.querySelector('#welcome form').outerHTML = '<textarea data-has-text="false" data-pending-input-initialized aria-label="消息"></textarea>';
    document.body.replaceChildren(...parsed.body.children);
  }, shellPage({home:true}));
  await expect(message).toHaveText('等待回答');
  await expect(rows).toHaveCount(0);
  await page.locator('#welcome').evaluate((el, html) => { el.outerHTML = html; }, welcomeArea);
  await expect(message).toHaveText('等待回答');
  await expect(page.locator('#reply-outline')).toHaveCount(1);
});

test('首页无回答时可调宽并重新打开，宽屏和窄屏分别恢复偏好', async t => {
  const page = await openChat(t, {url:'https://chatgpt.com/', html:shellPage({home:true})});
  const launcher = page.getByTestId('launcher');
  await expectWidth(page, 280);
  const move = await startResize(page);
  await move(110);
  await expectWidth(page, 390);
  const dock = await panel(page).boundingBox();
  const chat = await page.locator('main').boundingBox();
  const form = await page.locator('#welcome form').boundingBox();
  assert.equal(chat.x + chat.width, dock.x);
  assert.ok(Math.abs((chat.x + chat.width / 2) - (form.x + form.width / 2)) <= 1);
  await page.mouse.up();
  await page.getByTestId('collapse').click();
  await page.reload();
  await expect(launcher).toBeVisible();
  await launcher.click();
  await expectWidth(page, 390);
  await expect(page.getByTestId('empty')).toHaveText('等待回答');

  await page.setViewportSize({width:430, height:desktop.height});
  await expect(launcher).toBeVisible();
  const collapsed = await page.locator('#welcome form').boundingBox();
  await launcher.click();
  await expectWidth(page, 280);
  const overlayMove = await startResize(page);
  await overlayMove(55);
  await expectWidth(page, 335);
  assert.deepEqual(await page.locator('#welcome form').boundingBox(), collapsed);
  await page.mouse.up();
  await page.reload();
  await expect(launcher).toBeVisible();
  await launcher.click();
  await expectWidth(page, 335);
  // 首次发送可以导航到项目内会话；站点替换主节点时保留读者刚打开的窄屏大纲。
  await page.evaluate(() => {
    history.pushState({}, '', '/g/g-example/c/first-narrow');
    const main = document.querySelector('main');
    const next = main.cloneNode(true);
    next.querySelector('h1').outerHTML = '<article data-turn="user"><p>第一条消息</p></article>';
    main.replaceWith(next);
  });
  await page.waitForTimeout(180);
  await expectWidth(page, 335);
  await expect(page.getByTestId('empty')).toHaveText('等待回答');
  await page.setViewportSize(desktop);
  await expectWidth(page, 390);
  await expect(page.getByTestId('empty')).toHaveText('等待回答');
});

for (const scroll of ['inner','document']) {
  test(`点击定位、折叠祖先、同名标题、切换回答（${scroll} 滚动）`, async t => {
    const page = await openChat(t, {scroll});
    await depth(page, 0);
    await row(page,'隔离环境').getByTestId('label').click();
    await expect(current(page)).toHaveAttribute('aria-label','隔离环境');
    await expect.poll(() => page.locator('#deep-title').evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(260);
    await row(page,'扩展的工作原理').getByTestId('toggle').click();
    await expect(current(page)).toHaveAttribute('aria-label','扩展的工作原理');
    await row(page,'开发示例').nth(1).getByTestId('label').click();
    await expect(row(page,'开发示例').nth(1)).toHaveAttribute('aria-current','location');
    await expect.poll(() => page.locator('#repeat-2').evaluate(el => el.getBoundingClientRect().top)).toBeLessThan(260);
    await page.locator('#second-child').evaluate(el => el.scrollIntoView());
    await expect(current(page)).toHaveAttribute('aria-label','消息传递');
    await expect(row(page,'扩展的工作原理')).toHaveCount(0);
    await page.locator('#first-title').evaluate(el => el.scrollIntoView());
    await expect(current(page)).toHaveAttribute('aria-label','扩展的工作原理');
    await expect(row(page,'扩展的工作原理')).toHaveAttribute('aria-expanded','true');
    await page.locator('#repeat-1').evaluate(el => el.scrollIntoView());
    await expect(row(page,'扩展的工作原理')).toHaveAttribute('aria-expanded','false');
  });

  test(`滚动时临时展开当前标题及祖先，保留手动折叠与层级预设（${scroll} 滚动）`, async t => {
    const chapter = (level, id, name) => `<section class="chapter"><h${level} id="${id}">${name}</h${level}></section>`;
    const answers = `${question('怎样定位章节？')}
      <article data-turn="assistant"><div class="markdown">
        ${chapter(2, 'follow-root', '工作原理')}
        ${chapter(3, 'follow-child', '事件监听')}
        ${chapter(4, 'follow-deep', '滚动事件')}
        ${chapter(5, 'follow-leaf', '读取位置')}
        ${chapter(2, 'follow-other', '附录')}
        ${chapter(3, 'follow-other-child', '兼容性')}
      </div></article>
      ${question('还有其他入口吗？')}
      <article data-turn="assistant"><div class="markdown">
        ${chapter(2, 'follow-second', '其他入口')}
        ${chapter(3, 'follow-second-child', '键盘操作')}
      </div></article>`;
    const page = await openChat(t, {scroll, answers});
    const goTo = id => page.locator('#' + id).evaluate(el => el.scrollIntoView());
    const highlight = name => expect(current(page)).toHaveAttribute('aria-label', name);
    const root = row(page, '工作原理');
    const child = row(page, '事件监听');
    const deep = row(page, '滚动事件');
    const leaf = row(page, '读取位置');
    const other = row(page, '附录');

    // 移动正文并等待滚动帧，让“仍然收起”的断言在滚动处理后执行。
    async function nudgeWithinHeading() {
      const distance = await page.evaluate(async scroll => {
        const scroller = scroll === 'inner' ? document.querySelector('main') : document.scrollingElement;
        const top = scroller.scrollTop;
        scroller.scrollBy({top: 24, behavior: 'instant'});
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return scroller.scrollTop - top;
      }, scroll);
      assert.equal(distance, 24);
    }

    // 模拟流式正文重新挂载标题，等大纲替换旧行后再检查状态。
    async function replaceDeepHeading(visibleRow) {
      const oldRow = await visibleRow.elementHandle();
      await page.locator('#follow-deep').evaluate(heading => heading.replaceWith(heading.cloneNode(true)));
      await expect.poll(() => oldRow.evaluate(el => el.isConnected)).toBe(false);
      await oldRow.dispose();
    }

    await highlight('工作原理');
    await expect(deep).toHaveCount(0);
    await child.getByTestId('label').click();
    await highlight('事件监听');
    await expect(deep).toBeVisible();

    await depth(page, 1);
    await expect(child).toHaveCount(0);
    await nudgeWithinHeading();
    await highlight('工作原理');
    await expect(child).toHaveCount(0);

    await goTo('follow-deep');
    await highlight('滚动事件');
    for (const branch of [root, child, deep]) await expect(branch).toHaveAttribute('aria-expanded', 'true');
    await expect(leaf).toBeVisible();
    await expect(other).toHaveAttribute('aria-expanded', 'false');
    await expect(row(page, '兼容性')).toHaveCount(0);

    await deep.getByTestId('toggle').click();
    await expect(leaf).toHaveCount(0);
    await nudgeWithinHeading();
    await highlight('滚动事件');
    await expect(deep).toHaveAttribute('aria-expanded', 'false');
    await replaceDeepHeading(deep);
    await highlight('滚动事件');
    await expect(deep).toHaveAttribute('aria-expanded', 'false');
    await expect(leaf).toHaveCount(0);

    await goTo('follow-child');
    await highlight('事件监听');
    await expect(deep).toBeVisible();
    await expect(leaf).toHaveCount(0);
    await goTo('follow-deep');
    await highlight('滚动事件');
    await expect(leaf).toBeVisible();

    await depth(page, 1);
    await expect(root).toHaveAttribute('aria-expanded', 'false');
    await nudgeWithinHeading();
    await highlight('工作原理');
    await expect(child).toHaveCount(0);
    await replaceDeepHeading(root);
    await highlight('工作原理');
    await expect(child).toHaveCount(0);
    await goTo('follow-other');
    await highlight('附录');
    await expect(row(page, '兼容性')).toBeVisible();
    await expect(root).toHaveAttribute('aria-expanded', 'false');

    await roundSelector(page).click();
    await roundOptions(page).last().click();
    await highlight('其他入口');
    await expect(row(page, '键盘操作')).toBeVisible();
    await expect(root).toHaveCount(0);
    await goTo('follow-child');
    await highlight('事件监听');
    await expect(deep).toBeVisible();
    await expect(other).toHaveAttribute('aria-expanded', 'false');
  });
}

test('后台新回答不抢焦点，流式文本、会话路由与重新生成都会更新', async t => {
  const page = await openChat(t, { answers:firstAnswer });
  await expect(row(page,'扩展的工作原理')).toBeVisible();
  await page.locator('#thread').evaluate((thread, html) => thread.insertAdjacentHTML('beforeend',html), searchAnswer);
  await roundSelector(page).click();
  await expect(roundOptions(page)).toHaveCount(2);
  await expect(roundOptions(page)).toContainText(['回答','回答']);
  await page.keyboard.press('Escape');
  await expect(row(page,'搜索结论')).toHaveCount(0);
  const body = page.locator('#first-answer .markdown');
  await body.evaluate(node => node.insertAdjacentHTML('beforeend','<h2 id="stream-title">生</h2>'));
  await expect(row(page,'生')).toBeVisible();
  await page.locator('#stream-title').evaluate(el => { el.firstChild.appendData('成中'); });
  await expect(row(page,'生成中')).toBeVisible();
  await page.locator('[data-response-body]').evaluate(el => el.scrollIntoView());
  await expect(row(page,'搜索结论')).toBeVisible();
  await expect(row(page,'工具状态')).toHaveCount(0);
  await roundSelector(page).click();
  await expect(roundOptions(page).last()).toHaveAttribute('aria-checked', 'true');
  await roundOptions(page).first().click();
  await expect(row(page,'扩展的工作原理')).toBeVisible();
  await page.evaluate(html => {
    history.pushState({}, '', '/c/replaced');
    document.querySelector('#thread').innerHTML = html;
  }, noHeadings);
  await expect(page.getByTestId('empty')).toHaveText('这条回答没有标题');
  await expect(panel(page).getByRole('treeitem')).toHaveCount(0);
  await page.locator('#plain .markdown').evaluate(el => el.innerHTML='<h3>重新生成的内容</h3>');
  await expect(row(page,'重新生成的内容')).toBeVisible();
  await expect(page.locator('#reply-outline')).toHaveCount(1);
});

test('宽屏给正文及底部输入框留位，收起与深度在刷新后保留', async t => {
  const page = await openChat(t);
  const box = el => el.getBoundingClientRect().toJSON();
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => panel(page).evaluate(el => Math.round(el.getBoundingClientRect().width))).toBe(280);
  const composer = page.locator('.composer form');
  const thread = page.locator('#thread');
  // 样式表和首个 ResizeObserver 回调可能分两帧到达；在同一帧比较两侧边界。
  for (const target of [composer, thread]) {
    await expect.poll(() => target.evaluate(el => {
      const dock = document.querySelector('#reply-outline').shadowRoot.querySelector('[data-testid="panel"]');
      return el.getBoundingClientRect().right - dock.getBoundingClientRect().left;
    })).toBeLessThanOrEqual(1);
  }
  const reserved = (await thread.evaluate(box)).left;
  const formLeft = (await composer.evaluate(box)).left;
  await depth(page, 1);
  await page.getByTestId('collapse').click();
  await expect(page.getByTestId('launcher')).toBeVisible();
  await expect.poll(() => thread.evaluate(box).then(rect => rect.left)).toBeGreaterThan(reserved + 30);
  await expect.poll(() => composer.evaluate(box).then(rect => rect.left)).toBeGreaterThan(formLeft + 30);
  await page.reload();
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.getByTestId('launcher').click();
  await expect(panel(page).getByRole('treeitem')).toHaveCount(3);
});

test('窄屏入口、深色主题和宽窄屏切换分别保留桌面偏好', async t => {
  const page = await openChat(t);
  await page.getByTestId('collapse').click();
  await page.setViewportSize({width: 430, height:820});
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.locator('html').evaluate(el => el.classList.add('dark'));
  const oldWidth = await page.locator('#thread').evaluate(el => el.offsetWidth);
  await page.getByTestId('launcher').click();
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#reply-outline')).toHaveAttribute('data-dark','');
  assert.equal(await page.locator('#thread').evaluate(el => el.offsetWidth), oldWidth);
  const overlay = await panel(page).boundingBox();
  const topBar = await page.locator('.top').boundingBox();
  const input = await page.locator('.composer form').boundingBox();
  assert.ok(overlay.y >= topBar.y + topBar.height - 1);
  assert.ok(overlay.y + overlay.height <= input.y + 1);
  await screenshot(page, 'narrow-dark');
  await page.getByTestId('depth').click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await expect(panel(page)).toBeVisible();
  await page.evaluate(() => {
    const dialog = document.createElement('div');
    dialog.id = 'site-modal';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.innerHTML = '<button>关闭站点弹窗</button>';
    document.body.append(dialog);
    dialog.querySelector('button').focus();
  });
  await expect(panel(page)).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#site-modal').evaluate(el => el.remove());
  await expect(panel(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.getByTestId('launcher').click();
  await page.setViewportSize(desktop);
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.getByTestId('launcher').click();
  await expect(panel(page)).toBeVisible();
  await page.setViewportSize({width: 1000, height:820});
  // 1000px 视口减去 180px 侧栏，实际会话区域低于阈值。
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.setViewportSize(desktop);
  await expect(panel(page)).toBeVisible();
  await screenshot(page, 'desktop-dark');
});

test('键盘可以展开树、选择层级、定位正文', async t => {
  const page = await openChat(t);
  const button = page.getByTestId('depth');
  await button.focus();
  await button.press('ArrowDown');
  await expect(page.locator('[data-depth="2"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const first = row(page,'扩展的工作原理');
  await first.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(first).toHaveAttribute('aria-expanded','false');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(row(page,'内容脚本')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(current(page)).toHaveAttribute('aria-label','内容脚本');
});

test('长大纲随正文滚动，将高亮节点带入面板视区', async t => {
  const chapters = Array.from({ length: 80 }, (_, index) =>
    `<h2 id="part-${index}">章节 ${index}</h2><div class="space"></div>`).join('');
  const answers = `<article data-turn="assistant"><div class="markdown">${chapters}</div></article>`;
  const page = await openChat(t, {answers});
  await expect(panel(page).getByRole('treeitem')).toHaveCount(80);
  for (const number of [75, 3]) {
    await page.locator('#part-' + number).evaluate(el => el.scrollIntoView());
    await expect(current(page)).toHaveAttribute('aria-label', '章节 ' + number);
    await expect.poll(() => current(page).evaluate(el => {
      const row = el.getBoundingClientRect();
      const area = el.closest('.body').getBoundingClientRect();
      return row.top >= area.top - 1 && row.bottom <= area.bottom + 1;
    })).toBe(true);
  }
});

test('公开分享页识别正文，在超宽显式网格中为大纲留位并恢复原宽', async t => {
  const answers = `<ol data-conversation-transcript>
    <li data-message-role="user"><div data-markdown-text-style="user-message">用户标题</div></li>
    <li data-message-role="assistant"><h4 data-message-attribution>ChatGPT 说：</h4>
      <div data-assistant-markdown-root><h2>共享回答</h2><h3>正文标题</h3></div>
      <button><h2>复制回答</h2></button></li>
    <li data-message-role="user"><div data-markdown-text-style="user-message">下一阶段呢？</div></li>
    <li data-message-role="assistant"><div data-assistant-markdown-root><h2>共享补充回答</h2></div></li></ol>`;
  const page = await openChat(t, {url:'https://chatgpt.com/share/outline-test', publicGrid:true, answers});
  await expect(panel(page).getByRole('treeitem')).toHaveCount(2);
  await expect(row(page,'共享回答')).toBeVisible();
  await expect(row(page,'正文标题')).toHaveAttribute('aria-level','2');
  await roundSelector(page).click();
  await expect(roundOptions(page)).toHaveCount(2);
  await expect(roundOptions(page)).toContainText(['用户标题','下一阶段呢？']);
  await roundOptions(page).last().click();
  await expect(row(page,'共享补充回答')).toBeVisible();
  const body = page.locator('ol[data-conversation-transcript]');
  const left = loc => loc.evaluate(el => el.getBoundingClientRect().left);
  const openLeft = await left(body);
  const sidebar = await panel(page).boundingBox();
  // 固定定位以 12px 原生滚动条槽的内缘为界。根节点 clientWidth 在浏览器版本间有差异。
  assert.equal(await page.locator('html').evaluate(el => el.getBoundingClientRect().right), 1428);
  assert.equal(sidebar.x + sidebar.width, 1428);
  await expect(resizeHandle(page)).toHaveAttribute('aria-valuemax', '528');
  const conversation = await body.boundingBox();
  assert.ok(conversation.x + conversation.width <= sidebar.x + 1);
  const form = page.locator('form[data-mobile-composer]');
  await expect.poll(() => left(form)).toBe(openLeft);
  const move = await startResize(page);
  await move(80);
  await expectWidth(page, 360);
  await expect.poll(() => left(body)).toBe(openLeft - 40);
  await expect.poll(() => left(form)).toBe(openLeft - 40);
  await move(0);
  await expectWidth(page, 280);
  await page.mouse.up();
  await expect.poll(() => left(body)).toBe(openLeft);
  await expect.poll(() => left(form)).toBe(openLeft);
  await page.getByRole('textbox', {name: '共享会话输入框'}).click();
  await expect(page.getByRole('textbox', {name: '共享会话输入框'})).toBeFocused();
  await page.getByTestId('collapse').click();
  // 页面初始正文宽 768，在 1180px 聊天栏中居中，左侧另有 260px 会话列表。
  await expect.poll(() => left(body)).toBe(260 + (1180 - 768) / 2);
  await expect.poll(() => left(form)).toBe(260 + (1180 - 768) / 2);
  assert.ok((await left(body)) - openLeft >= 135);
  await page.getByTestId('launcher').click();
  await expect.poll(() => left(body)).toBe(openLeft);
  await page.setViewportSize({width: 1220, height: desktop.height});
  await expect(panel(page)).toBeVisible();
  await page.setViewportSize({width: 1150, height: desktop.height});
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.setViewportSize(desktop);
  await expect(panel(page)).toBeVisible();
});

test('宽表格能横向读到末列，仅靠右定位的固定输入栏可完整点击', async t => {
  const cells = Array.from({length: 18}, (_, i) => `<td style="min-width: 112px">指标 ${i + 1}</td>`).join('');
  const answers = `<article data-turn="assistant"><div class="markdown"><h2>指标对照</h2>
    <div id="wide-table" style="overflow-x:auto"><table><tbody><tr>${cells}</tr></tbody></table></div>
    </div></article>`;
  const page = await openChat(t, {answers, rightAnchored:true});
  await expect(row(page,'指标对照')).toBeVisible();
  const move = await startResize(page);
  await move(160);
  await expectWidth(page, 440);
  await page.mouse.up();
  const table = page.locator('#wide-table');
  const sidebar = await panel(page).boundingBox();
  const bounds = await table.boundingBox();
  assert.ok(bounds.x + bounds.width <= sidebar.x + 1);
  assert.ok(await table.evaluate(el => el.scrollWidth > el.clientWidth));
  await table.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  const last = await table.getByRole('cell', {name:'指标 18'}).boundingBox();
  assert.ok(last.x >= bounds.x && last.x + last.width <= bounds.x + bounds.width + 1);
  const composer = page.locator('.composer');
  const block = await page.locator('.site > aside').boundingBox();
  await expect.poll(() => composer.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(sidebar.x + 1);
  assert.ok((await composer.boundingBox()).x >= block.x + block.width - 1);
  const input = page.getByRole('textbox', {name:'消息'});
  await input.click();
  await expect(input).toBeFocused();
  await screenshot(page, 'wide-table');
});

test('拖动中聊天实际分栏，长文即时换行、卡片与输入栏保持居中，窄屏保留浮层', async t => {
  const page = await openChat(t, {html:shellPage()});
  const readShell = () => page.evaluate(() => {
    const rect = selector => {
      const {left, right, width} = document.querySelector(selector).getBoundingClientRect();
      return {left, right, width, center:(left + right) / 2};
    };
    const text = document.createRange();
    text.selectNodeContents(document.querySelector('#long-prose'));
    return {
      titlebar:rect('header.top'), headerSpacer:rect('.shell-titlebar-sidebar'), headerContent:rect('.titlebar-content'),
      actions:rect('.native-actions'), timeline:rect('#timeline'), prose:rect('#long-prose'),
      card:rect('#result-card'), composer:rect('#compose-box'),
      lines:new Set([...text.getClientRects()].map(box => box.top)).size,
      nativeNav:rect('#shell-navigation'), overflow:document.documentElement.scrollWidth - innerWidth,
    };
  });
  await expect(row(page, '阶段总结')).toBeVisible();
  await page.getByTestId('collapse').click();
  await expect(page.getByTestId('launcher')).toBeVisible();
  await expect.poll(() => page.locator('#timeline').evaluate(el => el.getBoundingClientRect().right)).toBe(desktop.width);
  const full = await readShell();
  await page.getByTestId('launcher').click();
  await expectWidth(page, 280);
  const move = await startResize(page);
  const measures = [];
  for (const [delta, width] of [[0,280], [100,380], [235,515], [32,312]]) {
    if (delta) await move(delta);
    await expectWidth(page, width);
    const dock = await panel(page).boundingBox();
    // 尚未抬起鼠标。在同一帧读取页面真实元素的边界与文本行数，验证内容已重排。
    const state = await readShell();
    const available = dock.x - full.nativeNav.right;
    const center = full.nativeNav.right + available / 2;
    assert.equal(state.timeline.right, dock.x, '可见会话滚动区域应在大纲左缘结束');
    assert.equal(state.titlebar.left, full.titlebar.left, '横跨左栏的原生顶栏必须保留左边缘');
    assert.deepEqual(state.headerSpacer, full.headerSpacer, '顶栏内的左栏占位不应发生偏移');
    assert.equal(state.headerContent.left, full.nativeNav.right);
    assert.equal(state.headerContent.right, dock.x);
    assert.equal(state.actions.right, dock.x - (full.titlebar.right - full.actions.right));
    assert.equal(state.titlebar.right, dock.x, '原生顶栏应在大纲左缘结束');
    assert.equal(state.timeline.width, available);
    for (const [name, value] of [['长文',state.prose], ['卡片',state.card], ['输入区',state.composer]]) {
      assert.ok(value.right <= dock.x + 1, name + '的右缘进入了大纲');
      assert.ok(Math.abs(value.center - center) <= 1, name + '应以剩余聊天区为中心');
    }
    assert.deepEqual(state.nativeNav, full.nativeNav);
    assert.equal(state.overflow, 0);
    if (width === 280 || width === 515) await screenshot(page, 'shell-width-' + width);
    if (width === 515) {
      const card = page.locator('#result-card');
      await card.evaluate(el => { el.scrollLeft = el.scrollWidth; });
      const last = await card.getByRole('columnheader', {name:'复核'}).boundingBox();
      assert.ok(last.x >= state.card.left && last.x + last.width <= state.card.right + 1);
      await card.evaluate(el => { el.scrollLeft = 0; });
    }
    measures.push(state);
  }
  const sameRow = await page.evaluate(() => {
    function boxParent(node) {
      let parent = node.parentElement;
      while (parent && getComputedStyle(parent).display === 'contents') parent = parent.parentElement;
      return parent;
    }
    const dock = document.querySelector('#reply-outline');
    const main = document.querySelector('main[data-app-shell-main-surface]');
    return boxParent(dock) === boxParent(main) && !['fixed','absolute'].includes(getComputedStyle(dock).position);
  });
  assert.ok(sameRow, '宽屏聊天与大纲应占据同一行的两个布局位置');
  assert.ok(measures[2].lines > measures[0].lines, '加宽大纲应让长文的实际行数增加');
  assert.ok(measures[2].card.width < measures[0].card.width);
  assert.ok(measures[3].lines < measures[2].lines, '反向拖动应让长文重新变宽');
  await page.mouse.up();
  await page.getByTestId('collapse').click();
  await expect.poll(readShell).toEqual(full);
  await page.setViewportSize({width:430, height:desktop.height});
  await expect(page.getByTestId('launcher')).toBeVisible();
  await expect(page.locator('#reply-outline')).toHaveAttribute('data-narrow','');
  const mobile = await readShell();
  await page.getByTestId('launcher').click();
  await expectWidth(page, 280);
  const mobileMove = await startResize(page);
  await mobileMove(80);
  await expectWidth(page, 360);
  const {actions: openActions, ...openContent} = await readShell();
  const {actions: closedActions, ...closedContent} = mobile;
  // 打开后入口已从原生操作组移出，操作组自身的宽度可以随之减小。
  assert.equal(openActions.right, closedActions.right);
  assert.deepEqual(openContent, closedContent);
  await page.mouse.up();
  t.diagnostic('面板280/380/515/312px对应的正文行数为 ' + measures.map(state => state.lines).join('/')
    + '，滚动器宽度为 ' + measures.map(state => state.timeline.width).join('/')
    + '，居中输入框横坐标为 ' + measures.map(state => state.composer.center).join('/'));
});

test('宽屏双向拖动时变换容器内的固定输入栏自由伸缩，键盘每次调整 10px', async t => {
  const page = await openChat(t, {transformed:true});
  const handle = resizeHandle(page);
  await expect(handle).toHaveAttribute('aria-orientation', 'vertical');
  await expect(handle).toHaveAttribute('aria-valuemin', '200');
  await expect(handle).toHaveAttribute('aria-valuemax', '620');
  const move = await startResize(page);
  for (const [delta, width] of [[120, 400], [-60, 220], [500, 620], [-120, 200]]) {
    await move(delta);
    await expectWidth(page, width);
    const dock = await panel(page).boundingBox();
    assert.equal(dock.x + dock.width, desktop.width);
    for (const selector of ['.main-column', '.composer']) {
      await expect.poll(() => page.locator(selector).evaluate(el => el.getBoundingClientRect().right)).toBe(dock.x);
    }
    assert.equal(await page.locator('.composer').evaluate(el => el.getBoundingClientRect().left), 180);
  }
  await page.mouse.up();
  await handle.press('ArrowRight');
  await expectWidth(page, 200);
  await handle.press('ArrowLeft');
  await expectWidth(page, 210);
  await handle.press('ArrowRight');
  await expectWidth(page, 200);
  await page.reload();
  await expectWidth(page, 200);
});

test('站点的左侧导航自行变宽或变窄时，大纲上限跟随且右边缘固定', async t => {
  const page = await openChat(t);
  const move = await startResize(page);
  await move(128);
  await page.mouse.up();
  await expectWidth(page, 408);
  const nativeSidebar = page.locator('.site > aside');
  for (const [sidebarWidth, maximum] of [[84, 716], [260, 540], [180, 620]]) {
    // 独立改变站点的侧栏，不触发浏览器窗口 resize。
    await nativeSidebar.evaluate((el, width) => { el.style.width = width + 'px'; }, sidebarWidth);
    await expect(resizeHandle(page)).toHaveAttribute('aria-valuemax', String(maximum));
    await expectWidth(page, 408);
    await expect.poll(() => panel(page).evaluate(el => el.getBoundingClientRect().right)).toBe(1440);
    await expect.poll(() => page.locator('.main-column').evaluate(el => el.getBoundingClientRect().right)).toBe(1032);
  }
});

test('拖动中流式追加标题，松手和再次拖动取消后大纲均同步正文', async t => {
  const page = await openChat(t, {answers:firstAnswer});
  const body = page.locator('#first-answer .markdown');
  let saved = 280;
  for (const [action, label] of [['commit', '生成中的新章节'], ['cancel', '取消拖动时新增的章节']]) {
    const move = await startResize(page);
    await move(40);
    await expectWidth(page, saved + 40);
    await body.evaluate((el, title) => {
      const heading = document.createElement('h2');
      heading.textContent = title;
      el.append(heading);
    }, label);
    // 跨越页面的流式更新合并窗口，再结束手势，覆盖拖动期间暂缓解析的实现。
    await page.waitForTimeout(180);
    if (action === 'cancel') await page.keyboard.press('Escape');
    else saved += 40;
    await page.mouse.up();
    await expectWidth(page, saved);
    await expect(row(page, label)).toBeVisible();
    await row(page, label).getByTestId('label').click();
    await expect(current(page)).toHaveAttribute('aria-label', label);
  }
});

test('919 与 920 像素聊天区切换不串用宽度，空间恢复后取回已保存的宽度', async t => {
  const page = await openChat(t);
  const move = await startResize(page);
  await move(140);
  await page.mouse.up();
  await expectWidth(page, 420);
  await screenshot(page, 'resized-desktop');
  // 视口内还有 180px 的原生会话列表；临时上限只改变显示，不覆盖用户设置。
  await page.setViewportSize({ width: 1100, height: desktop.height });
  await expectWidth(page, 280);
  await expect(resizeHandle(page)).toHaveAttribute('aria-valuemax', '280');
  // 仅点击手柄时保留原首选宽 420，不能将窗口临时上限 280 保存回去。
  await resizeHandle(page).click();
  await page.setViewportSize({ width: 1099, height: desktop.height });
  await expect(page.getByTestId('launcher')).toBeVisible();
  await page.getByTestId('launcher').click();
  await expectWidth(page, 280);
  await expect(resizeHandle(page)).toHaveAttribute('aria-valuemax', '903');
  const overlayMove = await startResize(page);
  await overlayMove(70);
  await expectWidth(page, 350);
  await page.mouse.up();
  await page.setViewportSize({ width: 330, height: desktop.height });
  await expectWidth(page, 314);
  await page.setViewportSize({ width: 430, height: desktop.height });
  await expectWidth(page, 350);
  await screenshot(page, 'resized-narrow');
  await page.reload();
  await page.getByTestId('launcher').click();
  await expectWidth(page, 350);
  await page.setViewportSize(desktop);
  await expectWidth(page, 420);
  await page.getByTestId('collapse').click();
  await page.getByTestId('launcher').click();
  await expectWidth(page, 420);
});

test('窄屏拖动到边界、Esc 取消和指针取消，均保持正文与浮层打开状态', async t => {
  const page = await openChat(t, { viewport: { width: 430, height: desktop.height } });
  await page.getByTestId('launcher').click();
  const original = await page.locator('#thread').boundingBox();
  const handle = resizeHandle(page);
  await expect(handle).toHaveAttribute('aria-valuemax', '414');
  const move = await startResize(page);
  await move(140);
  await expectWidth(page, 414);
  await move(-110);
  await expectWidth(page, 200);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expectWidth(page, 280);
  assert.deepEqual(await page.locator('#thread').boundingBox(), original);
  // 触摸或系统手势中断会在尚未抬起指针时触发 pointercancel。
  const cdp = await page.context().newCDPSession(page);
  try {
    const bounds = await handle.boundingBox();
    const x = Math.round(bounds.x + bounds.width / 2);
    const y = Math.round(bounds.y + 28);
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints: [{x,y}]});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints: [{x:x-50,y}]});
    await expectWidth(page, 330);
    await cdp.send('Input.dispatchTouchEvent', {type:'touchCancel', touchPoints: []});
    await expectWidth(page, 280);
  } finally {
    await cdp.detach();
  }
  await page.reload();
  await page.getByTestId('launcher').click();
  await expectWidth(page, 280);
});
