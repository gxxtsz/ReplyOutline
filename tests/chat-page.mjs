// 使用可控的 ChatGPT 会话页面，让扩展的域名匹配、流式更新和滚动定位均可离线验证。
const paragraphs = {
  'first-title': '浏览器扩展由一份清单和若干脚本组成。清单声明扩展在哪些页面运行，以及它需要哪些权限。',
  'child-title': '内容脚本可以读取页面里的标题、链接和文本。当对话出现新的回答时，它也能监听变化，更新旁边的大纲。',
  'deep-title': '浏览器为内容脚本提供独立的 JavaScript 运行环境。内容脚本和网页能够访问同一棵 DOM 树。',
  'repeat-1': '第一个示例从当前回答中提取各级标题，按文档顺序建立树形结构。',
  'repeat-2': '第二个示例为标题设置点击定位，并在阅读位置变化时同步选中对应条目。',
  'second-title': '当扩展包含多个运行环境时，可以通过消息传递在它们之间交换信息。',
  'second-child': '发送方提供消息，接收方处理请求后返回结果。',
};
const chapter = (level, id, title) => `<section class="chapter"><h${level} id="${id}">${title}</h${level}><p>${paragraphs[id]}</p></section>`;

export const firstQuestion = '<article data-turn="user"><div data-message-author-role="user"><h2>如何系统学习浏览器扩展开发？</h2></div></article>';
export const firstAnswer = `<article data-turn="assistant" id="first-answer"><div data-message-author-role="assistant"><div data-testid="assistant-message-content"><div class="markdown">
  ${chapter(2, 'first-title', '扩展的工作原理')}
  ${chapter(4, 'child-title', '内容脚本')}
  ${chapter(6, 'deep-title', '隔离环境')}
  ${chapter(2, 'repeat-1', '开发示例')}
  ${chapter(2, 'repeat-2', '开发示例')}
  <div data-testid="thinking-details"><h2>推理过程</h2></div>
  <pre><code># 字面标题</code></pre><p><strong>加粗的普通段落</strong></p>
  <div role="toolbar"><h2>工具栏</h2></div><div hidden><h2>隐藏标题</h2></div>
</div></div></div></article>`;
export const secondAnswer = `<article data-turn="assistant" id="second-answer"><div data-message-author-role="assistant"><div class="markdown">
  ${chapter(1, 'second-title', '扩展通信')}
  ${chapter(2, 'second-child', '消息传递')}
</div></div></article>`;
export const noHeadings = '<article data-turn="assistant" id="plain"><div data-message-author-role="assistant"><div class="markdown"><p><strong>加粗小节</strong></p><ul><li>第一点</li></ul></div></div></article>';
export const searchAnswer = '<article><div data-chatgpt-search-unit-key="ab:assistant"><header><h2>工具状态</h2></header><div data-response-body><h2>搜索结论</h2></div></div></article>';

/** 新会话的欢迎区没有回答节点或时间线。发送消息后由站点挂载会话内容。 */
export const welcomeArea = `<div id="welcome"><h1>今天有什么可以帮你？</h1>
  <form data-chatgpt-composer data-thread-find-composer><div data-composer-markdown aria-label="消息" role="textbox" contenteditable="true"></div>
  <button type="submit" aria-label="发送">发送</button></form></div>`;

/** 复现登录会话的应用外壳。站点以视口定宽，聊天主区通过多层 display:contents 参与横向 flex 布局。 */
export function shellPage({home = false} = {}) {
  const prose = [
    '把大纲停在页面右侧以后，阅读区的宽度取决于左边导航和右边面板之间的可用空间。阅读较长的小节时，标题、正文和底部输入框需要以同一阅读区为中心。',
    '拖动分隔线时，可以观察这段文字每一行的末尾。栏宽减小会增加文字行数；向右拖回时，文字会在放宽后的行内重新排列。这里保留了足够的文字来区分真正的换行和仅仅裁去右半边内容的情况。',
    '下方的对比表包含多列数据。外框应跟随正文一起缩放，完整的表格仍能在卡片内横向查看。在窄屏阅读时，顶栏与输入框需要保持可操作的位置。',
  ].join('');
  const rows = ['整理项目资料', '核对组件尺寸', '回归测试'].map((label, i) =>
    `<tr><th>${label}</th><td>${12 + i}</td><td>${28 + i}</td><td>${36 + i}</td><td>已完成</td><td>通过</td></tr>`
  ).join('');
  const header = nativeChatHeader({share: !home}).replace('<div class="titlebar-content"', '<div class="shell-titlebar-sidebar"></div><div class="titlebar-content"');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>项目进度 · ChatGPT</title><style>
    * { box-sizing:border-box } body { margin:0; color:#252525; font:16px/1.65 system-ui,"Microsoft YaHei",sans-serif }
    :root { --app-shell-left-panel-width:248px; --codex-window-zoom:1 } [data-app-shell-frame] { height:100dvh; overflow:hidden }
    [data-app-shell-workspace-row], [data-app-shell-workspace] { display:flex; width:100%; height:100%; min-width:0 }
    .contents { display:contents } #shell-navigation { flex:none; background:#f6f6f6; padding:80px 20px 20px }
    main { display:flex; flex:1 1 0%; min-width:0; flex-direction:column; height:100% }
    header.top { display:flex; position:fixed; top:0; left:0; right:var(--app-shell-trailing-sidebar-width,0px); height:60px; background:white; border-bottom:1px solid #eee }
    .shell-titlebar-sidebar { width:var(--app-shell-left-panel-width); flex:none; background:#f6f6f6 } .titlebar-content { flex:1; min-width:0 }
    .titlebar-content, .native-actions { display:flex; height:100%; align-items:center; gap:8px }
    .titlebar-content { justify-content:space-between; padding:0 22px } .native-actions button { width:36px; height:36px; border:0; background:white }
    [data-app-shell-main-content-layout] { min-height:0; flex:1; display:flex; flex-direction:column; padding-top:60px }
    [data-request-input-activity-root] { min-height:0; position:relative; flex:1; display:flex; flex-direction:column }
    #timeline { flex:1; min-height:0; overflow:auto; scrollbar-gutter:stable both-edges }
    #timeline::-webkit-scrollbar { width:8px; height:8px }
    [data-thread-user-message-navigation-content], .composer-inner { width:100%; max-width:808px; padding:0 20px; margin:auto }
    article { padding:26px 0 75vh } h2 { font-size:22px; margin:0 0 12px } p { margin:0 0 22px }
    #result-card { width:100%; overflow:auto; border:1px solid #ddd; border-radius:12px }
    table { border-collapse:collapse; width:100%; min-width:920px; text-align:left; white-space:nowrap }
    th,td { padding:7px 14px; border-bottom:1px solid #eee } thead { background:#f5f6f7 }
    footer { position:absolute; inset-inline:0; bottom:0; padding:12px 0 16px; background:white }
    form { width:100%; border:1px solid #bbb; border-radius:16px; padding:12px 18px }
    #welcome { margin:auto; width:min(100% - 40px, 768px) } #welcome h1 { text-align:center }
    #welcome form { display:flex; align-items:center; justify-content:space-between } #welcome [role=textbox] { flex:1; min-height:24px }
    #welcome button { border:0; border-radius:16px; background:#222; color:white; padding:6px 12px }
    @media(max-width:750px){ :root{--app-shell-left-panel-width:0px} #shell-navigation {display:none} }
  </style></head><body><div data-app-shell-frame style="width:calc(100vw / var(--codex-window-zoom) - var(--debug-panel-width, 0px)); --app-shell-trailing-sidebar-width:0px"><div data-app-shell-workspace-row><div data-app-shell-workspace>
    <aside id="shell-navigation" data-app-shell-left-panel-appearance style="width:var(--app-shell-left-panel-width)"><strong>我的项目</strong><p>项目进度</p></aside>
    <div data-app-shell-active-page class="contents"><div data-app-shell-page-surface class="contents"><div class="contents">
      <main data-app-shell-main-surface>${header}<div data-app-shell-main-content-layout><div data-request-input-activity-root>
        ${home ? welcomeArea : `<div id="timeline" data-app-action-timeline-scroll><div data-thread-user-message-navigation-content>
          <article data-turn="assistant"><div data-message-author-role="assistant"><div class="markdown">
            <h2>阶段总结</h2><p id="long-prose">${prose}</p>
            <h2>进度对照</h2><div id="result-card"><table><thead><tr><th>阶段</th><th>第一周</th><th>第二周</th><th>第三周</th><th>当前状态</th><th>复核</th></tr></thead><tbody>${rows}</tbody></table></div>
          </div></div></article>
        </div></div><footer><div class="composer-inner"><form id="compose-box" data-chatgpt-composer><div id="prompt-textarea" role="textbox" contenteditable="true">询问任何问题</div></form></div></footer>`}
      </div></div></main>
    </div></div></div>
  </div></div></div></body></html>`;
}

/** 构造原生顶栏，分享按钮外层的触发器容器与更多菜单在同一行内。 */
export function nativeChatHeader({share = true, legacy = false} = {}) {
  const label = legacy ? 'Share' : '分享';
  const button = `<button type="button" ${legacy ? 'data-testid="share-chat-button"' : ''}
    class="native-share" aria-label="${label}" title="${label}"><svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
    <path d="M10 12V2m-4 4 4-4 4 4M4 10v6a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-6"/></svg></button>`;
  const headerMarkers = legacy ? 'id="page-header"' : 'data-app-shell-titlebar data-app-shell-application-menu-bar';
  const titleMarkers = legacy ? '' : 'data-app-shell-main-titlebar data-testid="app-shell-header-context-menu-surface"';
  return `<header class="top" ${headerMarkers}>
    <div class="titlebar-content" ${titleMarkers}>
      <span>ChatGPT</span><div class="native-actions" ${legacy ? 'id="conversation-header-actions"' : ''}>
        <div><button type="button" class="native-more" aria-label="更多选项">⋯</button></div>
        ${share ? '<div class="share-trigger"><div>' + button + '</div></div>' : ''}
      </div></div></header>`;
}

/** 分享页的公开结构。固定轨道和无盒子的包裹层会让 body 的右边距无法传到正文。 */
export function sharePage(answers) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>共享回答</title><style>
    html { scrollbar-gutter:stable } html::-webkit-scrollbar { width:12px; height:12px }
    * { box-sizing: border-box } body { margin: 0; font: 16px/1.5 sans-serif }
    .grid { display: grid; grid-template-columns: 260px 1380px; width: 1640px }
    aside { height: 90vh; background:#f6f6f6 } main { width: 1180px }
    ol { margin:24px auto; padding:0; list-style:none; max-width:768px }
    footer { position:sticky; left:260px; right:0; bottom:0; width:1180px; min-width:0; grid-column:2; display:grid; padding:0 12px }
    [data-slot="composer-replacement"] { max-width:768px; margin:auto }
    form { position:relative; display:grid; border:1px solid #aaa; padding:8px }
  </style><div class="grid" data-testid="ds-document-layout"><aside>会话记录</aside>
    <div style="display:contents"><main data-slot="conversation">${answers}</main></div>
    <div style="display:contents"><div style="display:contents"><footer data-ds-composer>
      <div data-slot="composer"><div data-slot="composer-replacement"><form data-mobile-composer>
        <textarea aria-label="共享会话输入框"></textarea></form></div></div>
    </footer></div></div></div></html>`;
}

/** 构造桌面页面。inner 使用 main 作为独立滚动层，document 模拟共享页的文档滚动。 */
export function chatPage({ scroll = 'inner', answers = firstQuestion + firstAnswer + secondAnswer, rightAnchored = false, transformed = false, toolbar = false } = {}) {
  const headerStyles = toolbar ? `
      .top { display:flex; align-items:center; background:white; padding-block:0 }
      .titlebar-content { display:flex; align-items:center; justify-content:space-between; width:100% }
      .native-actions { display:flex; align-items:center; justify-content:flex-end; gap:8px }
      .native-actions button { font:inherit; cursor:pointer }
      .native-share { display:grid; place-items:center; border:0; border-radius:50%; background:white; width:36px; height:36px }
      .native-more { background:white; border:0; width:32px; height:32px; border-radius:50% }
      @media(max-width:500px) { .top { padding-inline:10px } }
    ` : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>扩展开发 · ChatGPT</title><style>
      * { box-sizing: border-box } body { margin: 0; font: 16px/1.7 system-ui, "Microsoft YaHei", sans-serif; color: #242424 }
      html.dark { color-scheme: dark } .dark body { color: #ececec; background: #212121 }
      .site { display: flex; min-width: 0 }
      .site > aside { width: 180px; height: 100vh; position: sticky; top: 0; flex: none; background: #f6f6f6; padding: 21px 16px }
      .site > aside p { font-size: 13px; color: #626262 } .dark .site > aside { background: #181818 }
      .main-column { min-width: 0; flex: 1; position: relative } .inner main { height: 100vh; overflow-y: auto }
      .top { position: sticky; top: 0; height: 54px; padding: 12px 20px; background: inherit; z-index: 2 }
      #thread { max-width: 760px; margin: auto; padding: 24px 42px 85vh }
      article { margin: 0 0 32px } article[data-turn="user"] { margin: 0 0 30px auto; background: #eee; color: #333; border-radius: 18px; padding: 12px 18px; width: fit-content }
      article[data-turn="user"] h2 { margin: 0; font-size: 14px; font-weight: 550 }
      h1,h2,h4,h6 { margin: 0 0 12px; line-height: 1.4 } h4 { font-size: 20px } h6 { font-size: 18px }
      p { margin: 0 0 12px } .chapter { min-height: 220px } .space { height: 200px }
      .composer { position: fixed; bottom: 12px; left: 180px; right: 0; padding: 0 20px; pointer-events: none }
      ${rightAnchored ? '.composer { left: auto; right: 0; width: calc(100% - 180px) }' : ''}${transformed ? '.main-column { transform: translateZ(0) } .composer { left:0; right:0 }' : ''}
      .composer form { margin: auto; max-width: 740px; padding: 12px 20px; border: 1px solid #bbb; border-radius: 18px; background:#fff; color:#444; pointer-events: auto }
      @media(max-width: 800px) { .site > aside { display:none } .composer { left: 0 } #thread { padding-inline: 18px } }
    ${headerStyles}</style></head><body class="${scroll}"><div class="site"><aside>ChatGPT<p>对话记录</p></aside>
      <div class="main-column"><main>${toolbar ? nativeChatHeader() : '<header class="top">ChatGPT</header>'}<div id="thread">${answers}</div>
        <div class="composer" id="thread-bottom-container"><form><div contenteditable="true" id="prompt-textarea" role="textbox" aria-label="消息">询问任何问题</div></form></div>
      </main></div></div><main hidden><article data-turn="assistant"><div class="markdown"><h1>过期会话</h1></div></article></main></body></html>`;
}

/**
 * 模拟项目会话的虚拟时间线。滚动条覆盖完整会话，正文只挂载视口附近的几轮，
 * 因此跳转到旧回答必须先移动滚动位置并等待目标节点重新挂载。
 * @param {{gap?:boolean,missingRound?:number}} [options] gap 模拟整段无法挂载。
 *   missingRound 指定哪个轮次只有占据原高度的空白占位元素，其前后仍有完整轮次。
 * @returns {string} 包含 30 轮独立测试消息的页面 HTML，不读取真实会话。
 */
export function virtualizedChatPage({gap = false, missingRound = 0} = {}) {
  const roundCount = 30;
  const roundHeight = 300;
  function roundMarkup(number, branch = false) {
    const prefix = branch ? 'branch-' : '';
    const key = prefix + 'prompt-' + number;
    const prompt = [2, 29].includes(number) ? '相同的历史提问' : '历史提问 ' + number;
    const label = branch ? '分支提问 ' + number : prompt;
    const title = (branch ? '分支回答 ' : '历史回答 ') + number;
    // 外壳、内容容器及已接受的提问共用轮次标识。提问与回答各自的搜索标识独立分配。
    return `<div data-virtualized-turn data-turn-key="${key}" class="fixture-virtual-turn">
      <div data-content-search-turn-key="${key}">
        <div data-chatgpt-search-unit-key="${prefix}search-user-${number}:user" data-accepted-prompt-id="${key}">
          <div data-user-message-bubble data-user-message-has-prompt>${label}</div>
        </div>
        <div data-chatgpt-search-unit-key="${prefix}answer-${number}:assistant" id="fixture-${prefix}answer-${number}">
          <div data-response-body><h2>${title}</h2><p>用于核对虚拟时间线的跳转目标。</p></div>
        </div>
      </div>
    </div>`;
  }
  const rounds = Array.from({length:roundCount}, (_, index) => {
    const number = index + 1;
    if (number === missingRound || (gap && number >= 11 && number <= 19)) {
      return '<div class="fixture-virtual-turn"></div>';
    }
    return roundMarkup(number);
  });
  const branch = [28, 29, 30].map(number => roundMarkup(number, true));
  const shell = '<div id="fixture-history"><div id="fixture-window"><div id="fixture-mounted"></div></div></div>';
  return chatPage({answers:shell, toolbar:true})
    .replace('<main>', '<main data-app-action-timeline-scroll>')
    .replace('id="thread"', 'id="thread" data-thread-find-target="conversation"')
    .replace('</head>', `<style>
      [data-app-action-timeline-scroll] { overflow-anchor:none }
      #thread { padding-block:0 }
      #fixture-history { height:${roundCount * roundHeight}px }
      #fixture-history, #fixture-window { display:flow-root }
      .fixture-virtual-turn { height:${roundHeight}px; padding-block:18px }
    </style></head>`)
    .replace('</body>', `<script>
      const fixtureRounds = ${JSON.stringify(rounds)};
      const fixtureHeight = ${roundHeight};
      const scrollRoot = document.querySelector('[data-app-action-timeline-scroll]');
      const thread = document.querySelector('#thread');
      const historyElement = document.querySelector('#fixture-history');
      const windowElement = document.querySelector('#fixture-window');
      const mounted = document.querySelector('#fixture-mounted');
      let windowEnd = fixtureRounds.length;
      let lastStart = -1;
      function mountFixtureWindow() {
        const firstVisible = Math.floor((scrollRoot.scrollTop - thread.offsetTop) / fixtureHeight);
        const start = Math.max(0, firstVisible - 2);
        if (start === lastStart) return;
        lastStart = start;
        const end = Math.min(windowEnd, start + 7);
        if (end < windowEnd) windowElement.setAttribute('data-virtualized-turns-below', 'true');
        else windowElement.removeAttribute('data-virtualized-turns-below');
        mounted.style.marginTop = start * fixtureHeight + 'px';
        mounted.innerHTML = fixtureRounds.slice(start, end).join('');
      }
      // 尚未挂载后续历史时，站点可能暂时缩短整个滚动区，并去掉下方占位标记。
      window.setFixtureWindowEnd = (end = fixtureRounds.length) => {
        windowEnd = end;
        historyElement.style.height = end * fixtureHeight + 'px';
        if (end < fixtureRounds.length) scrollRoot.scrollTop = scrollRoot.scrollHeight;
        lastStart = -1;
        mountFixtureWindow();
      };
      // 会话地址和共同历史都不变，模拟编辑旧提问后站点切换当前可见分支。
      window.replaceFixtureBranch = () => {
        fixtureRounds.splice(27, 3, ...${JSON.stringify(branch)});
        lastStart = -1;
        mountFixtureWindow();
      };
      scrollRoot.addEventListener('scroll', mountFixtureWindow);
      scrollRoot.scrollTop = scrollRoot.scrollHeight;
      mountFixtureWindow();
    </script></body>`);
}
