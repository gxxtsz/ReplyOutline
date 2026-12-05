(() => {
  'use strict';

  const api = globalThis.ReplyOutline;
  const layoutElements = api.titlebarSelector + ',form,textarea,#prompt-textarea';
  // 首次发送可能先从首页跳转到会话地址，再渲染助手消息。普通会话和项目内会话都要保留面板。
  const conversationPath = /^\/(?:g\/[^/]+\/)?c\/[^/]+\/?$/;
  // 同一隔离环境内只挂载一份控制器，避免重复注册页面监听。
  if (api.running) return;
  api.running = true;

  const defaultWidth = 280;
  const defaults = { depth: 2, wideCollapsed: false, wideWidth: defaultWidth, narrowWidth: defaultWidth };
  let preferences = { ...defaults };
  let widthPreview = null;
  let refreshAfterDrag = false;
  let url = location.href;
  let main = null;
  let answers = [];
  let rounds = [];
  let roundByAnswer = new Map();
  let roundHistory = null;
  let virtualWindow = null;
  let historyConnected = false;
  let historyTask = null;
  let historyFeedback = null;
  let scrollRoot = null;
  let current = null;
  let roots = [];
  let outlineDirty = true;
  let narrowOpen = false;
  let layout = null;
  let panel = null;
  let jump = null;
  let timer = 0;
  let frame = 0;
  let readingNavigated = false;
  let needsLayout = true;
  const events = new AbortController();
  const dock = api.createDockLayout(scheduleLayout);

  /** 校验扩展本地设置，损坏或未知的值分别恢复默认值。
   * depth 的 0 表示全部，1 至 6 表示可见树深；wideCollapsed 只描述宽屏开合。
   * 宽屏和窄屏各有独立的像素宽度。旧版设置缺少宽度时，两者分别回退到 280。 */
  function readPreferences(stored) {
    const width = value => Number.isSafeInteger(value) && value >= api.minPanelWidth ? value : defaultWidth;
    return {
      depth: Number.isInteger(stored?.depth) && stored.depth >= 0 && stored.depth <= 6 ? stored.depth : defaults.depth,
      wideCollapsed: typeof stored?.wideCollapsed === 'boolean' ? stored.wideCollapsed : defaults.wideCollapsed,
      wideWidth: width(stored?.wideWidth),
      narrowWidth: width(stored?.narrowWidth)
    };
  }

  /** 写入单个已验证的用户偏好，避免多个标签页修改不同选项时互相覆盖。
   * 正文、标题、会话地址和窄屏临时开合均保留在内容脚本内存中。 */
  function savePreference(key, value) {
    preferences[key] = value;
    try { chrome.storage.local.set({ [key]: value }).catch(() => {}); } catch { /* 扩展刚重载时仍可在本页阅读。 */ }
  }

  function scheduleReading() {
    if (!frame) frame = requestAnimationFrame(updateReading);
  }

  /** 将正文滚动和成功的大纲跳转合并到下一次阅读更新。重新排版和流式渲染也会
   * 刷新高亮，但它们单独发生时不会启动自动展开。 */
  function scheduleReadingFromNavigation() {
    readingNavigated = true;
    scheduleReading();
  }

  function scheduleLayout() {
    needsLayout = true;
    scheduleReading();
  }

  function setCollapsed(collapsed) {
    if (layout?.narrow) narrowOpen = !collapsed;
    else savePreference('wideCollapsed', collapsed);
    scheduleLayout();
  }

  /** 接收分隔线报告的实际像素宽度。preview 只更新下一帧布局，commit 在操作
   * 结束时写入当前模式的偏好，cancel 丢弃预览并恢复已保存宽度。 */
  function onWidthChange(width, phase) {
    if (!layout) return;
    const key = layout.narrow ? 'narrowWidth' : 'wideWidth';
    if (phase === 'preview') {
      widthPreview = { key, width };
      scheduleReading();
      return;
    }
    widthPreview = null;
    if (phase === 'commit' && width >= api.minPanelWidth && preferences[key] !== width) savePreference(key, width);
    if (refreshAfterDrag) scheduleRefresh();
    scheduleLayout();
  }

  function readVirtualWindow() {
    return api.findVirtualRounds(main, api.findAnswers(main));
  }

  /** 用户接管正文时停止扫描或定位，让其新的滚动位置优先。
   * 点击菜单中的取消按钮会停止扫描，并允许恢复原阅读位置。 */
  function cancelHistory(restore) {
    if (!historyTask) return;
    historyTask.cancelled = true;
    historyTask.restore &&= restore;
  }

  /** 将本次操作与会话和滚动容器绑定。换页、切换会话或容器移除后，
   * 尚未完成的扫描不得再滚动页面，也不得更新新会话的轮次索引。 */
  function beginHistory(kind, snapshot) {
    if (historyTask || !snapshot || !roundHistory || location.href !== url) return null;
    const root = snapshot.scrollRoot;
    const originalMain = main;
    const originalUrl = location.href;
    const top = root.scrollTop;
    const key = roundByAnswer.get(current?.element);
    const row = (snapshot.atEnd ? snapshot.rounds.at(-1) : snapshot.rounds.find(item => item.bottom > top))
      ?? snapshot.rounds.find(item => item.key === key) ?? snapshot.rounds.at(-1);
    const task = {kind, root, top, atEnd: snapshot.atEnd, anchor: row?.key, offset: row ? top - row.top : 0,
      cancelled: false, restore: true, activeKey: key ?? row?.key ?? null, read: readVirtualWindow};
    task.samePage = () => historyTask === task && originalMain === main && main?.isConnected
      && root.isConnected && (root.contains(main) || main.contains(root)) && originalUrl === location.href;
    task.valid = () => task.samePage() && !task.cancelled;
    // 扫描或定位期间由扩展控制滚动。虚拟行的高度变化时，浏览器的自动锚定
    // 可能把刚定位的视口拉回另一轮。结束时恢复网站原有的行内样式。
    const anchor = root.style.getPropertyValue('overflow-anchor');
    const priority = root.style.getPropertyPriority('overflow-anchor');
    root.style.setProperty('overflow-anchor', 'none');
    task.release = () => {
      if (root.style.getPropertyValue('overflow-anchor') === 'none') {
        if (anchor) root.style.setProperty('overflow-anchor', anchor, priority);
        else root.style.removeProperty('overflow-anchor');
      }
    };
    historyTask = task;
    historyFeedback = null;
    jump = null;
    scheduleReading();
    return task;
  }

  async function restoreHistoryPosition(task, entries) {
    const canRestore = () => task.samePage() && task.restore;
    if (!canRestore()) return;
    const session = {...task, valid: canRestore};
    if (task.atEnd) {
      for (let attempt = 0; canRestore() && attempt < 3; attempt++) {
        task.root.scrollTo({top: task.root.scrollHeight, behavior: 'instant'});
        if ((await api.waitForHistoryWindow(session))?.atEnd) return;
      }
    }
    const row = task.anchor && await api.locateHistoryRound(session, entries, task.anchor);
    if (!canRestore()) return;
    task.root.scrollTo({top: row ? row.top + task.offset : task.top, behavior: 'instant'});
    await api.waitForHistoryWindow(session);
  }

  async function loadHistory() {
    const initial = readVirtualWindow();
    const task = beginHistory('loading', initial);
    if (!task) return;
    let entries = null;
    try {
      entries = await api.scanRoundHistory(task);
      if (entries) {
        // 扫描开始时已经见过的提问，也必须按原有次序出现在扫描结果中。
        // 如果这段时间页面切换了分支，原窗口和新索引不能合并。
        const positions = new Map(entries.map((entry, index) => [entry.key, index]));
        const visible = initial.rounds.filter(row => row.key).map(row => positions.get(row.key));
        if (visible.some((position, index) => position === undefined || (index && position <= visible[index - 1]))) entries = null;
      }
      await restoreHistoryPosition(task, entries ?? roundHistory?.entries() ?? []);
      if (entries && task.valid() && !roundHistory.commit(entries)) entries = null;
    } finally {
      if (historyTask === task) {
        task.release();
        historyFeedback = !entries && !task.cancelled ? 'incomplete' : null;
        historyTask = null;
        refresh();
      }
    }
  }

  /** 按当前 DOM 中的实际回答定位，并保留用户刚选中的短回答。
   * 到达页尾后多个目标可能具有相同的 scrollTop，仍按实际元素同步大纲。 */
  function jumpToRound(element) {
    const answer = answers.find(item => item.element === element);
    if (url !== location.href || !scrollRoot || !api.scrollToAnswer(answer, scrollRoot, api.getReadingLine(scrollRoot, main))) {
      refresh();
      return false;
    }
    jump = {element: null, answer: element, top: scrollRoot.scrollTop};
    scheduleReadingFromNavigation();
    return true;
  }

  async function selectVirtualRound(key) {
    if (historyTask || location.href !== url) return;
    const snapshot = readVirtualWindow();
    const task = beginHistory('locating', snapshot);
    if (!task) return;
    let target = null;
    try {
      for (let attempt = 0; task.valid() && attempt < 3; attempt++) {
        const row = await api.locateHistoryRound(task, roundHistory.entries(), key, true);
        if (!row?.answer || !task.valid()) break;
        const answer = api.findAnswers(main).find(item => item.element === row.answer);
        if (!api.scrollToAnswer(answer, task.root, api.getReadingLine(task.root, main))) continue;
        const top = task.root.scrollTop;
        const settled = await api.waitForHistoryWindow(task);
        const mounted = settled?.rounds.find(item => item.key === key && item.answer);
        if (task.valid() && mounted && Math.abs(task.root.scrollTop - top) <= 2) {
          target = mounted.answer;
          break;
        }
      }
      if (!target) await restoreHistoryPosition(task, roundHistory?.entries() ?? []);
    } finally {
      if (historyTask === task) {
        task.release();
        historyFeedback = !target && !task.cancelled ? 'locateFailed' : null;
        historyTask = null;
        refresh();
        if (target) {
          jump = {element: null, answer: target, top: task.root.scrollTop};
          scheduleReadingFromNavigation();
        }
      }
    }
  }

  function showRounds(active, pending) {
    if (!roundHistory) {
      panel.setRounds(rounds, active);
      return;
    }
    const state = historyTask?.kind ?? historyFeedback
      ?? (historyConnected && roundHistory.isComplete() ? 'complete' : 'available');
    panel.setRounds(rounds, null, {state, activeKey: historyTask?.activeKey ?? active
      ?? rounds.find(round => round.prompt === pending)?.key ?? null});
  }

  function createPanel() {
    const view = api.createPanel({
      onDepth(depth) {
        readingNavigated = false;
        savePreference('depth', depth);
        scheduleReading();
      },
      onCollapsed: setCollapsed,
      onWidthChange,
      onHistoryAction() {
        if (historyTask?.kind === 'loading') cancelHistory(true);
        else if (!historyTask) void loadHistory();
      },
      onSelectRound(element, key) {
        if (roundHistory && key) void selectVirtualRound(key);
        else if (!historyTask) jumpToRound(element);
      },
      onJump(element) {
        cancelHistory(false);
        if (!element.isConnected || !scrollRoot?.contains(element) || !current?.element.contains(element)) {
          refresh();
          return;
        }
        api.scrollToHeading(element, scrollRoot, api.getReadingLine(scrollRoot, main));
        // 页尾两个同名标题可能只能滚到同一个 scrollTop，保留刚点中的实际元素。
        jump = { element, answer: current.element, top: scrollRoot.scrollTop };
        scheduleReadingFromNavigation();
      }
    });
    document.body.append(view.host);
    return view;
  }

  // 页面弹出模态对话框时暂时让出焦点和图层。保留停靠间距可避免关闭对话框后正文跳动。
  function syncSiteModal() {
    const dialogs = document.querySelectorAll('dialog:modal,[role="dialog"][aria-modal="true"],[role="alertdialog"][aria-modal="true"]');
    const modal = [...dialogs].some(node => !node.closest('[hidden],[aria-hidden="true"]') && node.getClientRects().length
      && getComputedStyle(node).visibility === 'visible');
    panel.host.toggleAttribute('data-site-modal', modal);
    if (modal) panel.cancelResize();
    panel.host.inert = modal;
  }

  /** 仅在正文标题、顺序或父子关系有变化时替换面板快照。连续生成普通段落时，
   * 复用相同数组可避免打断键盘焦点和树内滚动。树深最多为六层。 */
  function sameTree(first, second) {
    return first.length === second.length && first.every((node, i) => node.element === second[i].element
      && node.label === second[i].label && sameTree(node.children, second[i].children));
  }

  /** 消息正文流式追加很频繁。只有提问的标签、来源元素或跳转目标改变时，才给面板新的列表快照。 */
  function sameRounds(first, second) {
    return first.length === second.length && first.every((item, i) =>
      item.prompt === second[i].prompt && item.answer === second[i].answer && item.label === second[i].label
      && item.key === second[i].key && item.number === second[i].number && item.status === second[i].status);
  }

  function updateReading() {
    frame = 0;
    if (!main || !panel) return;
    // 指针事件和正文换行引发的 scroll 可能在同一帧出现多次。拖动期间只提交
    // 最后一个宽度，松手后再按最终排版重新定位当前标题。
    if (widthPreview && !needsLayout) {
      const next = dock.previewWidth(layout, widthPreview.width);
      if (next) {
        layout = next;
        panel.setWidth(next.width);
        observer.takeRecords();
        return;
      }
      needsLayout = true;
    }
    if (needsLayout) {
      needsLayout = false;
      const sizes = widthPreview ? { ...preferences, [widthPreview.key]: widthPreview.width } : preferences;
      const next = dock.update(main, sizes, narrowOpen, panel);
      // 离开窄屏后，下一次进入窄屏仍由用户主动打开。
      if (!next.narrow) narrowOpen = false;
      layout = next;
      panel.setLayout(next);
      observer.takeRecords();
    }
    if (widthPreview) return;
    // 加载过程会主动滚动正文，只更新菜单操作状态。结束后根据恢复的位置同步大纲。
    if (historyTask) {
      showRounds(null, null);
      return;
    }
    const navigated = readingNavigated;
    readingNavigated = false;
    const line = scrollRoot ? api.getReadingLine(scrollRoot, main) : 0;
    if (jump && (!roundByAnswer.has(jump.answer) || !scrollRoot || (jump.element && !jump.element.isConnected)
      || Math.abs(scrollRoot.scrollTop - jump.top) > 1)) jump = null;
    const lastRound = rounds.at(-1);
    const pending = lastRound && (roundHistory ? lastRound.status === 'pending' : !lastRound.answer)
      ? lastRound.prompt : null;
    const answer = (jump && answers.find(item => item.element === jump.answer))
      || (scrollRoot && api.pickAnswer(answers, line, scrollRoot, pending));
    if (!answer) {
      // 空首页或阅读到最后一条尚待回复的提问时，保留选择器和面板设置，同时清除上一个回答的目录。
      if (current) {
        current = null;
        roots = [];
      }
      showRounds(null, pending);
      panel.setOutline({ answer: null, roots, depth: preferences.depth, active: null, navigated: false });
      return;
    }
    showRounds(roundByAnswer.get(answer.element), pending);
    const changed = current?.element !== answer.element;
    current = answer;
    if (outlineDirty || changed) {
      const next = api.buildOutline(answer);
      if (changed || !sameTree(roots, next)) roots = next;
      // 切换分支时旧标题可能留在 DOM 中但已隐藏，不能继续占用高亮。
      if (jump?.element && !hasHeading(roots, jump.element)) jump = null;
      outlineDirty = false;
    }
    const active = jump?.element ?? api.pickHeading(roots, line, scrollRoot);
    panel.setOutline({ answer: current.element, roots, depth: preferences.depth, active, navigated });
  }

  function hasHeading(nodes, element) {
    return nodes.some(node => node.element === element || hasHeading(node.children, element));
  }

  /** 更新当前会话的面板、回答和滚动监听。首页准备好就能显示空大纲；
   * 只有出现助手回答才绑定滚动器。进入下一条会话或离开聊天页时清除旧标题及监听。 */
  function refresh() {
    clearTimeout(timer);
    timer = 0;
    if (widthPreview && main?.isConnected && panel?.host.isConnected && location.href === url) {
      syncSiteModal();
      if (widthPreview) {
        // 拖动中可能同时收到流式正文。保留一次刷新，避免持续重新扫描整段对话。
        refreshAfterDrag = true;
        return;
      }
    }
    refreshAfterDrag = false;
    const nextMain = api.findMain();
    const routeChanged = location.href !== url;
    if (main !== nextMain || routeChanged) {
      panel?.cancelResize();
      // 窄屏用户可能已经在首页手动打开了大纲。首次提交以及同一路径内替换 main 时保留开合状态。
      const previousPath = new URL(url).pathname;
      const firstConversation = previousPath === '/' && conversationPath.test(location.pathname);
      if (previousPath !== location.pathname && !firstConversation) narrowOpen = false;
      cancelHistory(false);
      historyTask?.release();
      historyTask = null;
      if (main !== nextMain || previousPath !== location.pathname) {
        roundHistory = virtualWindow = historyFeedback = null;
        historyConnected = false;
      }
      url = location.href;
      current = null;
      roots = [];
      jump = null;
      readingNavigated = false;
      needsLayout = true;
      panel?.setOutline({ answer: null, roots, depth: preferences.depth, active: null, navigated: false });
    }
    main = nextMain;
    answers = api.findAnswers(main);
    const rendered = api.findVirtualRounds(main, answers);
    let next;
    if (rendered) {
      virtualWindow = rendered;
      roundHistory ??= api.createRoundHistory();
      if (!historyTask) {
        historyConnected = roundHistory.update(rendered);
        if (historyConnected && roundHistory.isComplete() && historyFeedback === 'incomplete') historyFeedback = null;
        next = {rounds: roundHistory.list(rendered, historyConnected), byAnswer: rendered.byAnswer};
      }
    } else if (!roundHistory || !virtualWindow?.scrollRoot.isConnected
      || !(virtualWindow.scrollRoot.contains(main) || main?.contains(virtualWindow.scrollRoot))) {
      cancelHistory(false);
      roundHistory = virtualWindow = historyFeedback = null;
      historyConnected = false;
      next = api.findRounds(main, answers);
    }
    if (next) {
      if (!sameRounds(rounds, next.rounds)) rounds = next.rounds;
      roundByAnswer = next.byAnswer;
    }
    const nextScroll = virtualWindow?.scrollRoot ?? (answers.length ? api.getScrollRoot(answers[0].element, main) : null);
    if (scrollRoot !== nextScroll) {
      scrollTarget(scrollRoot)?.removeEventListener('scroll', scheduleReadingFromNavigation);
      scrollRoot = nextScroll;
      scrollTarget(scrollRoot)?.addEventListener('scroll', scheduleReadingFromNavigation, { passive: true });
      jump = null;
      readingNavigated = false;
      needsLayout = true;
    }
    const chatPath = location.pathname === '/' || conversationPath.test(location.pathname);
    // 首条消息可能比输入框更早挂载；分享页也可能只呈现提问。两者都能提供真实轮次。
    const hasPrompts = rounds.length > 0 && (chatPath || location.pathname.startsWith('/share/'));
    if (!answers.length && !hasPrompts && !(chatPath && api.isChatSurface(main))) {
      panel?.destroy();
      panel = current = layout = jump = null;
      roots = [];
      dock.clear();
      return;
    }
    outlineDirty = true;
    if (!panel) {
      panel = createPanel();
      syncSiteModal();
      needsLayout = true;
      // 第一次绘制就让正文、固定输入栏和面板使用同一组尺寸，避免先看到一帧覆盖布局。
      cancelAnimationFrame(frame);
      updateReading();
      return;
    }
    // 站点切换会话时可能连同顶栏一起移除入口。下一帧直接挂入新的操作组，
    // 新顶栏尚未就绪时，placeHost 会把同一个入口放回页面边缘。
    if (!panel.host.isConnected) needsLayout = true;
    syncSiteModal();
    scheduleReading();
  }

  function scrollTarget(element) {
    return element === document.scrollingElement ? window : element;
  }

  // 使用固定合并窗口。即使回答连续流式输出，每一批变化也会按时显示。
  function scheduleRefresh() {
    if (!timer) timer = setTimeout(refresh, 100);
  }

  const observer = new MutationObserver(records => {
    let changed = false;
    for (const record of records) {
      if (record.target === panel?.host) continue;
      // 这些标签只影响顶栏入口的定位。回答中的按钮提示变化不必重扫整段对话。
      if (record.type === 'attributes' && ['aria-label', 'title', 'dir'].includes(record.attributeName)) {
        if (layout?.collapsed && (record.target.closest(api.titlebarSelector) || record.target.contains(panel.host))) scheduleLayout();
        continue;
      }
      changed = true;
      if (layout?.collapsed && record.target.closest?.(api.titlebarSelector)) needsLayout = true;
      if (record.type === 'attributes' && (record.target === document.documentElement || record.target === document.body
        || record.target === main || record.target.contains(main)
        || (layout?.collapsed && record.target.contains(panel.host)))) needsLayout = true;
      if (record.type === 'childList' && (record.target === document.body || !main?.contains(record.target)
        || [...record.addedNodes].some(node => node.nodeType === 1
          && (node.matches(layoutElements) || node.querySelector(layoutElements))))) needsLayout = true;
    }
    if (changed) scheduleRefresh();
  });
  // 只观察会影响语义或可见性的属性；大纲位于 Shadow DOM 中，其内部变化不会反馈到这里。
  observer.observe(document.documentElement, { childList: true, characterData: true, subtree: true, attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'aria-label', 'title', 'dir', 'aria-modal', 'role', 'inert', 'open', 'data-theme', 'data-turn',
      'data-app-shell-main-surface', 'data-chatgpt-composer', 'data-pending-input-initialized', 'data-composer-markdown',
      'data-dil-response', 'data-d-component',
      'data-message-author-role', 'data-markdown-text-style', 'data-testid', 'data-chatgpt-selection-message-id',
      'data-chatgpt-search-unit-key', 'data-response-body', 'data-message-role', 'data-assistant-markdown-root',
      'data-user-message-bubble', 'data-markdown-copy', 'data-virtualized-turn', 'data-virtualized-turns-below',
      'data-turn-key', 'data-content-search-turn-key', 'data-accepted-prompt-id', 'data-talvt-turn-state'] });
  // 滚到物理边界后继续转动滚轮也表示恢复阅读；此时浏览器可能不会再派发 scroll 事件。
  document.addEventListener('wheel', event => {
    if (event.deltaY && !event.ctrlKey && scrollRoot?.contains(event.target)
      && !event.composedPath().includes(panel?.host)) cancelHistory(false);
    if (jump && event.deltaY && !event.ctrlKey && scrollRoot?.contains(event.target)
      && main?.contains(event.target) && !event.composedPath().includes(panel?.host)) {
      jump = null;
      scheduleReadingFromNavigation();
    }
  }, {passive: true, signal: events.signal});
  // 正文点击、滚动条和触摸操作表示用户已接管页面。菜单内的点击由面板自行处理。
  for (const type of ['pointerdown', 'touchstart']) {
    document.addEventListener(type, event => {
      if (scrollRoot?.contains(event.target) && !event.composedPath().includes(panel?.host)) cancelHistory(false);
    }, {capture: true, passive: true, signal: events.signal});
  }
  document.addEventListener('keydown', event => {
    if (!historyTask) return;
    if (event.key === 'Escape' && event.composedPath().includes(panel?.host)) cancelHistory(true);
    else if (!event.composedPath().includes(panel?.host)
      && ['Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', ' ', 'Enter'].includes(event.key)) cancelHistory(false);
  }, {capture: true, signal: events.signal});
  window.addEventListener('resize', scheduleLayout, { signal: events.signal });
  window.addEventListener('pageshow', scheduleRefresh, { signal: events.signal });
  window.addEventListener('popstate', scheduleRefresh, { signal: events.signal });
  window.navigation?.addEventListener('currententrychange', scheduleRefresh, { signal: events.signal });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !panel?.host.inert && layout?.narrow && !layout.collapsed
      && !event.target.closest?.('[role="dialog"],dialog,[role="alertdialog"]')) setCollapsed(true);
  }, { signal: events.signal });

  function onStorage(changes, area) {
    if (area !== 'local') return;
    for (const key of Object.keys(defaults)) {
      if (key in changes) preferences[key] = readPreferences({ [key]: changes[key].newValue })[key];
    }
    scheduleLayout();
  }
  chrome.storage.onChanged.addListener(onStorage);
  chrome.storage.local.get(defaults).then(values => { preferences = readPreferences(values); }).catch(() => {})
    .finally(refresh);

  window.addEventListener('pagehide', event => {
    cancelHistory(false);
    historyTask?.release();
    historyTask = null;
    if (event.persisted) return;
    observer.disconnect();
    events.abort();
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    scrollTarget(scrollRoot)?.removeEventListener('scroll', scheduleReadingFromNavigation);
    dock.destroy();
    panel?.destroy();
    chrome.storage.onChanged.removeListener(onStorage);
  }, { signal: events.signal });
})();
