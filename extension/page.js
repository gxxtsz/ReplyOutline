(() => {
  'use strict';

  // 网页聊天和公开分享使用不同的渲染器。分享页的会话列表在 li 上标角色，正文另有独立标记。
  const author = '[data-message-author-role="assistant"],[data-message-role="assistant"]';
  const styledBody = '[data-markdown-text-style="assistant-message"],[data-assistant-markdown-root]';
  const searchUnit = '[data-chatgpt-search-unit-key$=":assistant"]';
  const assistantTurn = '[data-turn="assistant"]';
  const contentBody = '[data-testid="assistant-message-content"]';
  const marker = [author, searchUnit, assistantTurn, styledBody, contentBody].join(',');
  const boundary = [author, searchUnit, assistantTurn, '[data-chatgpt-selection-message-id]'].join(',');
  const bodySelector = [styledBody, contentBody, '.markdown', '[data-response-body]'].join(',');
  const userRole = '[data-message-author-role="user"],[data-message-role="user"]';
  const userBody = '[data-user-message-bubble],[data-markdown-text-style="user-message"]';
  const userMarker = [userRole, userBody, '[data-turn="user"]', '[data-chatgpt-search-unit-key$=":user"]'].join(',');
  const conversation = '[data-thread-find-target="conversation"]';
  const virtualTurn = '[data-virtualized-turn]';
  const turnsBelow = '[data-virtualized-turns-below="true"]';
  const turnKeyAttributes = ['data-turn-key', 'data-content-search-turn-key', 'data-accepted-prompt-id'];
  const turnKeySelector = [...turnKeyAttributes.map(name => `[${name}]`), '[data-chatgpt-search-unit-key$=":user"]'].join(',');
  const headingSelector = 'h1,h2,h3,h4,h5,h6';
  const illustrationComponents = new Set(['card', 'box', 'row', 'grid', 'grid-item', 'table']);
  const titlebarSelector = 'header,[role="banner"],#page-header,#conversation-header-actions,[data-app-shell-main-titlebar],[data-testid="conversation-header"]';
  const hidden = '[hidden],[inert],[aria-hidden="true"],.sr-only';
  const controls = [
    hidden, 'nav,aside,form,button,dialog,template,script,style,svg',
    '[role="button"],[role="toolbar"],[role="menu"],[role="tooltip"],[role="dialog"],[role="navigation"]',
    'details:not([open])', '[data-message-attribution]', '[data-message-content-controls]'
  ].join(',');
  const excluded = [
    controls, 'pre', '[data-message-author-role]:not([data-message-author-role="assistant"])',
    '[data-message-role]:not([data-message-role="assistant"])',
    '[data-turn="user"]', '[data-markdown-text-style="user-message"]', '[data-chatgpt-search-unit-key$=":user"]',
    '[data-testid*="reasoning" i]', '[data-testid*="thinking" i]', '[data-testid*="thought" i]',
    '[data-testid*="tool-" i]', '[data-testid*="search-results" i]'
  ].join(',');
  const attachmentSelector = 'img,picture,video,audio,a[download],[data-file-id],[data-attachment],[data-message-attachment],[data-testid*="attachment" i],[data-testid*="file-pill" i]';
  const promptExcluded = [controls, attachmentSelector, '[data-markdown-copy],[data-user-message-actions],[data-message-actions]'].join(',');

  function visibleIn(element, excludedSelector) {
    if (!element.isConnected || element.closest(excludedSelector)) return false;
    // display: contents 的包装层没有自己的盒子，子标题仍可见。
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (style.display !== 'contents') {
        return node.checkVisibility
          ? node.checkVisibility({ visibilityProperty: true, opacityProperty: true })
          : node.getClientRects().length > 0;
      }
    }
    return false;
  }

  function visible(element) {
    return visibleIn(element, excluded);
  }

  /** 查找当前可见的聊天主区域。兼容语义化 main、旧版会话容器和新版时间线。
   * @returns {HTMLElement|null} 找不到主区域时返回 null，由页面监听器等待挂载。 */
  function findMain() {
    for (const selector of [conversation, 'main,[role="main"]', '[data-app-action-timeline-scroll]']) {
      const region = [...document.querySelectorAll(selector)].find(visible);
      if (region) return region;
    }
    return null;
  }

  /** 在还没有助手消息时确认页面已经挂载聊天界面。首页可能只有欢迎标题和输入框，
   * 而登录或浏览器验证页面也可能有 role="main"，因此要依据聊天外壳或输入框标记判断。
   * @param {HTMLElement|null} main 当前可见的主区域，也可能是会话内的时间线。
   * @returns {boolean} 是否能在此区域展示等待首条回答的面板。
   */
  function isChatSurface(main) {
    if (!main) return false;
    const surface = main.closest('main,[role="main"]') ?? main;
    return surface.matches('[data-app-shell-main-surface],[data-slot="conversation"]')
      || main.matches('[data-thread-find-target="conversation"],[data-app-action-timeline-scroll]')
      || Boolean(surface.querySelector('#prompt-textarea,form[data-chatgpt-composer],textarea[data-pending-input-initialized],[data-composer-markdown],[data-testid="composer"]'));
  }

  /** 找到当前聊天顶栏中「分享」按钮在横向操作组中占用的布局项，供收起入口与它并排。
   * @param {HTMLElement} main 当前会话主区；顶栏也可能挂在主区外。
   * @returns {HTMLElement|null} 包含分享按钮的直属分支或按钮本身。尚未挂载或没有
   * 可见分享按钮时返回 null，调用方继续使用页面边缘入口。 */
  function findShareAnchor(main) {
    const controls = 'button,[role="button"]';
    const chatMain = main.closest('main,[role="main"]');
    for (const bar of document.querySelectorAll(titlebarSelector)) {
      const owner = bar.closest('main,[role="main"]');
      if (owner && chatMain && owner !== chatMain) continue;
      if (bar.closest('article,aside,nav,dialog,[role="dialog"],[data-turn],[data-message-role],[data-message-author-role],[data-chatgpt-search-unit-key]')) continue;
      for (const button of bar.querySelectorAll(controls)) {
        if (button.closest('[hidden],[inert],[aria-hidden="true"],[role="menu"],[role="dialog"]')) continue;
        const name = button.getAttribute('aria-label') || button.title || button.textContent || '';
        if (!button.matches('[data-testid="share-chat-button"],[data-testid="share-conversation-button"]')
          && !/^(?:分享(?:聊天|对话|對話)?|share(?: (?:chat|conversation))?)$/i.test(name.trim())) continue;
        if (!button.getClientRects().length || (button.checkVisibility
          ? !button.checkVisibility({visibilityProperty: true, opacityProperty: true})
          : getComputedStyle(button).visibility !== 'visible')) continue;

        // 新版顶栏的分享图标包了两层提示框容器。沿父链找到它与「聊天操作」等控件
        // 共用的横排，将入口放在整条分支旁边，让原生按钮保有独立的点击和提示范围。
        let item = button;
        let firstRowItem = null;
        for (let group = item.parentElement; group; item = group, group = group.parentElement) {
          const style = getComputedStyle(group);
          const row = style.display.includes('flex') && style.flexDirection.startsWith('row');
          if (row) firstRowItem ??= item;
          if (row && [...group.children].some(peer => peer !== item && peer.id !== 'reply-outline'
            && (peer.matches(controls) || peer.querySelector(controls)))) return item;
          if (group === bar || group.matches('[role="toolbar"],#conversation-header-actions')) return firstRowItem ?? button;
        }
      }
    }
    return null;
  }

  function matching(scope, selector) {
    return scope.matches(selector) ? [scope, ...scope.querySelectorAll(selector)] : [...scope.querySelectorAll(selector)];
  }

  /** 根据页面标记查找已呈现的助手回答，保持对话顺序。同一条消息的多段 Markdown 共用一项。
   * @param {HTMLElement|null} main findMain 返回的主区域。
   * @returns {{element: HTMLElement, bodies: HTMLElement[]}[]} element 是消息定位容器；
   * bodies 只含正文。无标题或仍在生成的回答也会返回，以便切换到正确的空状态。 */
  function findAnswers(main) {
    if (!main) return [];
    const groups = new Map();
    for (const part of main.querySelectorAll(marker)) {
      if (!visible(part)) continue;
      let element = part;
      for (let node = part; node && node !== main; node = node.parentElement) {
        if (node.matches(boundary)) element = node;
      }
      if (!groups.has(element)) groups.set(element, []);
      groups.get(element).push(part);
    }
    const answers = [];
    for (const [element, parts] of groups) {
      const searchUnits = parts.filter(node => node.matches(searchUnit));
      const authors = parts.filter(node => node.matches(author));
      const scopes = searchUnits.length ? searchUnits : authors.length ? authors : [element];
      const bodies = new Set();
      for (const scope of scopes) {
        // 搜索消息还含来源和结果卡片，仅采集明确标记为答复正文的部分。
        let selector = bodySelector;
        if (searchUnits.length) {
          const hasBody = scope.matches('[data-response-body]') || scope.querySelector('[data-response-body]');
          selector = hasBody ? '[data-response-body]' : styledBody;
        }
        const found = matching(scope, selector).filter(visible);
        if (!found.length && !searchUnits.length) found.push(scope);
        found.forEach(node => bodies.add(node));
      }
      const outerBodies = [...bodies].filter(body => {
        for (let node = body.parentElement; node && node !== main; node = node.parentElement) {
          if (bodies.has(node)) return false;
        }
        return true;
      });
      answers.push({ element, bodies: outerBodies });
    }
    return answers;
  }

  function promptLabel(prompt) {
    // 用户气泡是复制区、附件卡和消息操作的兄弟。分享页和旧版会话通过角色或文本样式标记正文。
    const bodies = [];
    for (const node of matching(prompt, userBody)) {
      if (!bodies.at(-1)?.contains(node) && visibleIn(node, controls)) bodies.push(node);
    }
    if (!bodies.length) bodies.push(matching(prompt, userRole).find(node => visibleIn(node, controls)) ?? prompt);
    function read(element) {
      if (!visibleIn(element, promptExcluded)) return '';
      if (element.tagName === 'BR') return ' ';
      if (!element.querySelector(promptExcluded)) return element.innerText;
      const pieces = [];
      for (const child of element.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) pieces.push(child.nodeValue);
        else if (child instanceof HTMLElement) {
          const value = read(child);
          if (child.matches('div,p,pre,blockquote,li,ol,ul,section,article,h1,h2,h3,h4,h5,h6')) pieces.push(' ', value, ' ');
          else pieces.push(value);
        }
      }
      return pieces.join('');
    }
    const text = bodies.map(read).join(' ').replace(/\s+/g, ' ').trim();
    return text || (prompt.querySelector(attachmentSelector) ? '附件提问' : '提问');
  }

  /** 按当前主区域内的消息顺序配对提问和回答。嵌套的角色、气泡和回合标记只生成一个提问；
   * 一次提问后的所有可见回答归入同一轮，首个回答作为点击目标。未收到回答的提问仍可显示。
   * @param {HTMLElement|null} main findMain 返回的当前会话主区域。
   * @param {Array<{element:HTMLElement,bodies:HTMLElement[]}>} answers findAnswers 返回的有序可见回答。
   * @returns {{rounds:Array<{prompt:HTMLElement|null,label:string,answer:HTMLElement|null}>,byAnswer:Map<HTMLElement,HTMLElement>}}
   * rounds 保存轮次、提问标签与首个回答元素；无提问的独立回答也能作为一轮跳转。
   * byAnswer 将每条真实回答映射到所属轮次的首个回答元素，供滚动时同步选中状态。
   */
  function findRounds(main, answers) {
    const rounds = [];
    const byAnswer = new Map();
    if (!main) return {rounds, byAnswer};
    const prompts = [];
    for (const node of main.querySelectorAll(userMarker)) {
      if (!prompts.at(-1)?.contains(node) && visibleIn(node, controls)) prompts.push(node);
    }
    let index = 0;
    let current = null;
    function addPrompt() {
      const prompt = prompts[index++];
      current = { prompt, label: promptLabel(prompt), answer: null };
      rounds.push(current);
    }
    for (const {element} of answers) {
      while (index < prompts.length && (prompts[index].compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)) addPrompt();
      if (current) {
        current.answer ??= element;
        byAnswer.set(element, current.answer);
      } else {
        rounds.push({prompt: null, label: '回答', answer: element});
        byAnswer.set(element, element);
      }
    }
    while (index < prompts.length) addPrompt();
    return {rounds, byAnswer};
  }

  function readTurnKey(shell) {
    // 外壳和已接受的提问使用同一轮次标识。搜索用的标识可能属于另一命名空间，
    // 只有缺少正式的轮次标识时才采用搜索标识。正式标识互相冲突时等待重绘完成。
    const keys = new Set();
    const fallback = new Set();
    for (const element of matching(shell, turnKeySelector)) {
      if (!visibleIn(element, controls)) continue;
      for (const name of turnKeyAttributes) {
        const key = element.getAttribute(name)?.trim();
        if (key) keys.add(key);
      }
      const searchKey = element.getAttribute('data-chatgpt-search-unit-key')?.trim();
      if (searchKey?.endsWith(':user') && searchKey.length > ':user'.length) fallback.add(searchKey.slice(0, -':user'.length));
    }
    const candidates = keys.size ? keys : fallback;
    return candidates.size === 1 ? candidates.values().next().value : null;
  }

  /** 读取 ChatGPT 虚拟会话列表当前挂载的窗口。行外壳同属一个偏移容器，按站点给出的顺序返回；
   * 标识冲突或提问正文尚未挂载的行也要保留，调用方可据此等待重绘，避免把缺口当成连续历史。
   * @param {HTMLElement|null} main findMain 返回的聊天主区。
   * @param {Array<{element:HTMLElement,bodies:HTMLElement[]}>} answers findAnswers 返回的当前回答。
   * @returns {{scrollRoot:HTMLElement,rounds:Array<{key:string|null,label:string,prompt:HTMLElement|null,answer:HTMLElement|null,pending:boolean,top:number,bottom:number}>,byAnswer:Map<HTMLElement,string>,atStart:boolean,atEnd:boolean}|null}
   * 无可辨认的虚拟窗口时返回 null。top 和 bottom 是相对滚动内容起点的 CSS 像素坐标。
   * prompt 是当前实际识别到的用户消息元素，answer 是同一外壳内的首个可定位回答。pending 只表示
   * 已到真实页尾、已见该提问且尚未出现回答；未挂载正文的中间轮次不属于等待回答。
   * byAnswer 只关联同一轮次外壳内的回答和经核对的用户提问标识。atStart 和 atEnd 为当前窗口的边界证据，
   * 扫描方还需检查窗口连续性和边界是否稳定，才能确认目录覆盖整条当前会话。
   */
  function findVirtualRounds(main, answers) {
    const scope = main && matching(main, conversation).find(node => visibleIn(node, controls));
    if (!scope) return null;
    const visibleShells = [...scope.querySelectorAll(virtualTurn)].filter(shell => visibleIn(shell, controls));
    const lane = visibleShells[0]?.parentElement;
    const marginTop = lane?.style.marginTop;
    if (!marginTop?.endsWith('px') || visibleShells.some(shell => shell.parentElement !== lane)) return null;
    // 同一窗口内短暂不可见的行也要保留。它没有可确认的提问时，索引扫描不能越过这一行。
    const children = [...lane.children];
    const firstShell = children.findIndex(shell => shell.matches(virtualTurn));
    const lastShell = children.findLastIndex(shell => shell.matches(virtualTurn));
    const shells = children.slice(firstShell, lastShell + 1)
      .filter(shell => shell.matches(virtualTurn) || (visibleIn(shell, controls) && shell.offsetHeight > 0));

    const scrollRoot = getScrollRoot(lane, scope);
    const scrollTop = scrollRoot.scrollTop;
    const docRoot = document.scrollingElement ?? document.documentElement;
    const origin = scrollRoot === docRoot ? 0 : scrollRoot.getBoundingClientRect().top + scrollRoot.clientTop;
    const atStart = scrollTop <= 2 && Math.abs(parseFloat(marginTop)) <= 0.5;
    const atEnd = scrollTop + scrollRoot.clientHeight >= scrollRoot.scrollHeight - 2 && !scope.querySelector(turnsBelow);
    const byShell = new Map();
    const byAnswer = new Map();
    const rounds = shells.map(shell => {
      const key = shell.matches(virtualTurn) ? readTurnKey(shell) : null;
      const prompt = matching(shell, userMarker).find(node => visibleIn(node, controls))
        ?? matching(shell, '[data-accepted-prompt-id]').find(node => visibleIn(node, controls)) ?? null;
      const rect = shell.getBoundingClientRect();
      const round = {
        key, label: prompt ? promptLabel(prompt) : '提问', prompt, answer: null, pending: false,
        top: scrollTop + rect.top - origin, bottom: scrollTop + rect.bottom - origin
      };
      byShell.set(shell, round);
      return round;
    });
    for (const {element} of answers) {
      const round = byShell.get(element.closest(virtualTurn));
      if (!round) continue;
      round.answer ??= element;
      if (round.key) byAnswer.set(element, round.key);
    }
    const last = rounds.at(-1);
    if (atEnd && last.key && last.prompt && !last.answer) {
      last.pending = !matching(shells.at(-1), marker).some(visible);
    }
    return {scrollRoot, rounds, byAnswer, atStart, atEnd};
  }

  function headingLabel(element) {
    // 标题常含行内代码、加粗、复制链接按钮。遍历文本同时剪掉按钮和隐藏的辅助文本。
    if (!element.childElementCount) return element.textContent.replace(/\s+/g, ' ').trim();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (!visible(node)) return NodeFilter.FILTER_REJECT;
        return node.tagName === 'BR' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      }
    });
    let label = '';
    for (let node = walker.nextNode(); node; node = walker.nextNode()) label += node.nodeValue ?? ' ';
    return label.replace(/\s+/g, ' ').trim();
  }

  /** 判断 H1–H6 是否属于插图或交互组件。站点也用标题标签渲染图名、说明和读数，
   * 它们不参与正文章节的层级计算。只检查标题的祖先，因此正文标题可以提到图示或包含数字。
   * @param {HTMLElement} element 当前回答中的候选标题。
   * @returns {boolean} 是否应在读取标题文字和建立父子关系前跳过此元素。
   */
  function isIllustrationHeading(element) {
    if (element.closest('figure,figcaption,canvas,[role="img"],[role="graphics-document"]')) return true;
    const response = element.closest('[data-dil-response]');
    if (!response) return false;
    // 富文本回答的根同时包含正文和图示。只看这一份回答内部的展示组件，允许普通 div、section 包裹章节。
    for (let node = element; node !== response; node = node.parentElement) {
      if (illustrationComponents.has(node.getAttribute('data-d-component'))) return true;
    }
    return false;
  }

  /** 为单条回答建立标题树。子标题归到前面最近的较浅标题之下，跳级不补空节点。
   * @param {{element: HTMLElement, bodies: HTMLElement[]}|null} answer findAnswers 返回的某条回答。
   * @returns {Array<{element: HTMLElement, label: string, level: number, children: Array}>}
   * 返回有序根节点。level 从 1 开始，表示实际树深；原始元素作为跳转目标，使同名标题可独立定位。 */
  function buildOutline(answer) {
    const roots = [];
    const stack = [];
    for (const body of answer?.bodies ?? []) {
      for (const element of matching(body, headingSelector)) {
        if (isIllustrationHeading(element) || !visible(element)) continue;
        const label = headingLabel(element);
        if (!label) continue;
        const rank = Number(element.tagName[1]);
        while (stack.length && stack.at(-1).rank >= rank) stack.pop();
        const node = { element, label, level: stack.length + 1, children: [] };
        (stack.at(-1)?.node.children ?? roots).push(node);
        stack.push({ rank, node });
      }
    }
    return roots;
  }

  /** 找到实际承载回答纵向滚动的容器。嵌套页面选最近的可滚动祖先，普通长页面使用文档根。
   * @param {HTMLElement|null} answerElement 当前消息或任何已知消息容器。
   * @param {HTMLElement|null} main 尚未出现消息时用于查找滚动容器的起点。
   * @returns {HTMLElement} 可读取 scrollTop、scrollHeight 并执行 scrollTo 的元素。 */
  function getScrollRoot(answerElement, main) {
    const docRoot = document.scrollingElement ?? document.documentElement;
    let firstContainer = null;
    for (let node = answerElement ?? main; node && node !== docRoot && node !== document.body; node = node.parentElement) {
      if (!['auto', 'scroll', 'overlay'].includes(getComputedStyle(node).overflowY)) continue;
      firstContainer ??= node;
      if (node.scrollHeight > node.clientHeight + 1) return node;
    }
    return docRoot.scrollHeight > docRoot.clientHeight + 1 ? docRoot : firstContainer ?? docRoot;
  }

  function viewport(scrollRoot) {
    const height = document.documentElement.clientHeight;
    if (scrollRoot === document.scrollingElement) return { top: 0, bottom: height };
    const rect = scrollRoot.getBoundingClientRect();
    const top = rect.top + scrollRoot.clientTop;
    return { top: Math.max(0, top), bottom: Math.min(height, top + scrollRoot.clientHeight) };
  }

  /** 计算阅读线的纵坐标。它位于滚动区域上缘以内，并为覆盖正文的固定、粘性顶栏留出间距。
   * @param {HTMLElement} scrollRoot getScrollRoot 返回的容器。
   * @param {HTMLElement|null} main 聊天主区域，用其中心横坐标排除页面侧栏。
   * @returns {number} 相对于浏览器视口的 CSS 像素坐标，可直接与 getBoundingClientRect().top 比较。 */
  function getReadingLine(scrollRoot, main) {
    const { top, bottom } = viewport(scrollRoot);
    const mainRect = (main ?? scrollRoot).getBoundingClientRect();
    const center = (mainRect.left + mainRect.right) / 2;
    let line = top + Math.min(64, (bottom - top) * 0.15);
    for (const header of document.querySelectorAll('header,[role="banner"],#page-header,[data-testid="conversation-header"]')) {
      const rect = header.getBoundingClientRect();
      if (rect.height <= 0 || rect.top > line || rect.bottom <= line - 12 || rect.left > center || rect.right < center) continue;
      for (let node = header; node && node !== document.body; node = node.parentElement) {
        if (['fixed', 'sticky'].includes(getComputedStyle(node).position)) {
          line = Math.max(line, rect.bottom + 12);
          break;
        }
      }
    }
    return Math.max(top, Math.min(bottom - 1, line));
  }

  function atBottom(scrollRoot) {
    return scrollRoot.scrollTop > 0 && scrollRoot.scrollTop + scrollRoot.clientHeight >= scrollRoot.scrollHeight - 2;
  }

  function bodyEdgeRect(bodies, last, excludedSelector = excluded) {
    // 无盒子的正文外壳仍可能只有裸文本。逐层检查对应端的子节点，找到实际行盒就停止。
    function measure(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!node.nodeValue.trim() || !visibleIn(node.parentElement, excludedSelector)) return null;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        return rect.height ? rect : null;
      }
      if (!(node instanceof HTMLElement) || !visibleIn(node, excludedSelector)) return null;
      const rect = node.getBoundingClientRect();
      if (rect.height) return rect;
      for (let child = last ? node.lastChild : node.firstChild; child; child = last ? child.previousSibling : child.nextSibling) {
        const box = measure(child);
        if (box) return box;
      }
      return null;
    }
    for (let i = last ? bodies.length - 1 : 0; i >= 0 && i < bodies.length; i += last ? -1 : 1) {
      const box = measure(bodies[i]);
      if (box) return box;
    }
    return null;
  }

  function answerRect({ element, bodies }) {
    const rect = element.getBoundingClientRect();
    if (rect.height || !bodies.length) return rect;
    return { top: bodyEdgeRect(bodies, false)?.top ?? rect.top, bottom: bodyEdgeRect(bodies, true)?.bottom ?? rect.bottom };
  }

  /** 用阅读线选出当前回答。流式追加下方消息不会把目录强制切到末条；
   * 首条回答尚未抵达阅读线时可预览首条，滚动到底时允许选中无法抵达阅读线的最后一条短回答。
   * @param {Array<{element: HTMLElement, bodies: HTMLElement[]}>} answers 当前已加载的有序回答。
   * @param {number} readingLine 阅读线的视口纵坐标。
   * @param {HTMLElement} scrollRoot 当前滚动容器。
   * @param {HTMLElement|null} pendingPrompt 末轮已提交但尚无回答的用户消息。用户滚到该提问时可显示等待状态。
   * @returns {{element: HTMLElement, bodies: HTMLElement[]}|null} 当前回答；没有回答或已读到待回答的末轮时返回 null。 */
  function pickAnswer(answers, readingLine, scrollRoot, pendingPrompt = null) {
    if (!answers.length) return null;
    const { top, bottom } = viewport(scrollRoot);
    if (pendingPrompt && visibleIn(pendingPrompt, controls)) {
      const rect = pendingPrompt.getBoundingClientRect();
      const bubble = rect.height ? null : pendingPrompt.querySelector(userBody) ?? pendingPrompt;
      const first = bubble ? bodyEdgeRect([bubble], false, controls) : rect;
      const end = bubble ? bodyEdgeRect([bubble], true, controls) : rect;
      // 很短的聊天整页都在视口内，不必等滚动条离开 0，就可展示刚发出的末轮。
      const atEnd = scrollRoot.scrollTop + scrollRoot.clientHeight >= scrollRoot.scrollHeight - 2;
      if (first && end && first.top < bottom && end.bottom > top && (first.top <= readingLine || atEnd)) return null;
    }
    const last = answers.at(-1);
    const lastRect = answerRect(last);
    if (atBottom(scrollRoot) && lastRect.top < bottom && lastRect.bottom >= top) return last;
    let previous = null;
    for (const answer of answers) {
      const rect = answerRect(answer);
      if (rect.top > readingLine) {
        if (previous && answerRect(previous).bottom <= top && rect.top < bottom) return answer;
        break;
      }
      previous = answer;
    }
    return previous ?? answers[0];
  }

  /** 在有序标题树内定位阅读线已经越过的最近标题。页底短段落无法顶齐时选中最后可见标题。
   * @param {Array} roots buildOutline 返回的根节点。
   * @param {number} readingLine 当前阅读线的视口纵坐标。
   * @param {HTMLElement} scrollRoot 当前滚动容器。
   * @returns {HTMLElement|null} 正文中的真实标题；回答无标题时返回 null。 */
  function pickHeading(roots, readingLine, scrollRoot) {
    const limit = atBottom(scrollRoot) ? viewport(scrollRoot).bottom - 1 : readingLine + 1;
    let selected = null;
    function visit(nodes) {
      for (const node of nodes) {
        if (node.element.getBoundingClientRect().top > limit) return false;
        selected = node.element;
        if (!visit(node.children)) return false;
      }
      return true;
    }
    visit(roots);
    return selected ?? roots[0]?.element ?? null;
  }

  /** 将真实标题滚到阅读线，保留文档和 URL；嵌套聊天区仅滚动相应容器。
   * @param {HTMLElement} element 来自大纲节点的正文标题，若流式重绘已经替换该元素则忽略。
   * @param {HTMLElement} scrollRoot getScrollRoot 返回的容器。
   * @param {number} readingLine 阅读线的视口纵坐标；浏览器会将靠近页底的目标限制在滚动范围内。 */
  function scrollToHeading(element, scrollRoot, readingLine) {
    if (!element?.isConnected || !scrollRoot.contains(element)) return;
    scrollToLine(element.getBoundingClientRect().top, scrollRoot, readingLine);
  }

  function scrollToLine(targetTop, scrollRoot, readingLine) {
    const top = scrollRoot.scrollTop + targetTop - readingLine;
    scrollRoot.scrollTo({ top, behavior: 'instant' });
  }

  /** 将一轮的首个回答滚到阅读线。普通消息从回答容器上缘定位；display: contents
   * 的回答容器没有自身盒子，改用第一段可测量正文或其首个可见文本行定位。
   * @param {{element:HTMLElement,bodies:HTMLElement[]}|null} answer 来自 findAnswers 的回答记录。
   * @param {HTMLElement} scrollRoot getScrollRoot 返回的文档根或嵌套滚动区。
   * @param {number} readingLine 视口内的阅读线纵坐标。元素已移除或还没有可测量正文时不滚动。
   * @returns {boolean} 是否找到同一滚动区内可见的目标并完成定位（包含已到达目标的情况）。
   */
  function scrollToAnswer(answer, scrollRoot, readingLine) {
    if (!answer || !scrollRoot.contains(answer.element) || !visible(answer.element)) return false;
    const rect = answer.element.getBoundingClientRect();
    const box = rect.height ? rect : bodyEdgeRect(answer.bodies, false);
    if (!box) return false;
    scrollToLine(box.top, scrollRoot, readingLine);
    return true;
  }

  Object.assign(globalThis.ReplyOutline ??= {}, {
    findMain, isChatSurface, findShareAnchor, titlebarSelector, findAnswers, findRounds, findVirtualRounds, buildOutline,
    getScrollRoot, getReadingLine, pickAnswer, pickHeading, scrollToHeading, scrollToAnswer
  });
})();
