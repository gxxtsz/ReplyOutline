(() => {
  'use strict';

  /** 只向扩展内容脚本所在的隔离世界公开面板工厂。 */
  const api = globalThis.ReplyOutline ??= {};
  const sidebarFrame = '<rect x="2.5" y="3.5" width="13" height="11" rx="2"/><path d="M11 4v10"/>';
  const icons = {
    open: sidebarFrame + '<path d="m8 7-2 2 2 2"/>',
    close: sidebarFrame + '<path d="m6 7 2 2-2 2"/>',
    down: '<path d="m5 7 4 4 4-4"/>',
  };

  function icon(name) {
    return '<svg aria-hidden="true" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">' + icons[name] + '</svg>';
  }

  /**
   * 创建「大纲」面板及收起后的入口。调用方负责将 host 挂入页面，并通过下方
   * 设置接口传入布局、问答轮次及标题树。面板只保留浏览状态，从不改写回答正文。
   * @param {object} callbacks 接收用户操作的控制器回调。
   * @param {(depth:number)=>void} callbacks.onDepth 用户应用预设时触发，0 表示所有层，
   *   1～6 表示标题树的默认可见层数。重复选当前值也触发，以便重置手动和临时展开。
   * @param {(collapsed:boolean)=>void} callbacks.onCollapsed 请求展开或收起；最终状态由 setLayout 回传。
   * @param {(heading:HTMLElement)=>void} callbacks.onJump 点击标题或按回车时，传入回答中的原始标题元素。
   * @param {(answer:HTMLElement|null,key?:string)=>void} callbacks.onSelectRound 用户选择轮次时，
   *   普通会话传入回答元素，虚拟列表额外传入稳定的轮次标识。可定位的旧回答尚未挂载时，
   *   answer 为 null，由控制器根据 key 补载并核对目标，再同步阅读位置和标题树。
   * @param {()=>void} [callbacks.onHistoryAction] 点击历史按钮时触发。控制器根据当前状态
   *   开始或取消扫描，并通过 setRounds 回传扫描状态和已确认的轮次。
   * @param {(width:number,phase:'preview'|'commit'|'cancel')=>void} callbacks.onWidthChange
   *   width 是当前模式允许范围内的 CSS 像素宽度。拖动中传 preview；松手或方向键调整
   *   传 commit；中断时传 cancel，控制器丢弃临时预览并忽略该宽度。
   * @returns {{host:HTMLElement,placeHost:Function,setLayout:Function,setWidth:Function,setRounds:Function,setOutline:Function,cancelResize:Function,destroy:Function}}
   *   host 为带开放 Shadow DOM 的宿主；destroy 会解绑页面监听器并移除宿主。
   */
  api.createPanel = function createPanel({onDepth, onCollapsed, onJump, onSelectRound, onHistoryAction, onWidthChange}) {
    const host = document.createElement('div');
    host.id = 'reply-outline';
    // 扩展样式加载之前隐藏宿主，避免未排版的控件短暂挤占 ChatGPT 正文。
    host.style.setProperty('display', 'none', 'important');
    const shadow = host.attachShadow({mode: 'open'});
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = chrome.runtime.getURL('panel.css');
    sheet.addEventListener('load', () => {
      host.style.removeProperty('display');
      revealRow(markedRow);
    }, {once: true});
    const frame = document.createElement('div');
    frame.className = 'frame';
    // 此模板只使用扩展内置图标与固定文案。所有来自回答的标题通过 textContent 写入。
    frame.innerHTML = `
      <aside class="panel" id="outline-panel" data-testid="panel" aria-labelledby="outline-title">
        <div class="resize-handle" data-testid="resize-handle" role="separator" aria-label="调整大纲宽度"
          aria-orientation="vertical" aria-controls="outline-panel" tabindex="0" title="拖动调整大纲宽度，或使用左右方向键"></div>
        <header>
          <h2 id="outline-title">大纲</h2>
          <div class="depth-picker">
            <button type="button" class="depth" data-testid="depth" aria-haspopup="menu" aria-expanded="false" aria-controls="depth-menu">
              <span class="depth-value"></span>${icon('down')}
            </button>
            <div class="menu" id="depth-menu" role="menu" aria-label="显示层级" hidden></div>
          </div>
          <button type="button" class="panel-toggle collapse" data-testid="collapse" aria-label="收起大纲" title="收起大纲" aria-controls="outline-panel">${icon('close')}</button>
        </header>
        <div class="round-picker" hidden>
          <button type="button" class="round-selector" data-testid="round-selector" aria-haspopup="menu" aria-expanded="false" aria-controls="round-menu">
            <span class="round-text"></span><span class="round-status" hidden></span>${icon('down')}
          </button>
          <p class="round-history-status" data-testid="round-history-status" role="status"></p>
          <div class="menu round-menu" id="round-menu" data-testid="round-menu" role="menu" aria-label="选择问答轮次" tabindex="-1" hidden>
            <button type="button" class="round-history-action" data-testid="round-history-action" role="menuitem" tabindex="-1" hidden></button>
            <div class="round-items" role="none"></div>
          </div>
        </div>
        <div class="body">
          <div class="tree" role="tree" aria-label="回答大纲"></div>
          <p class="empty" data-testid="empty" role="status"></p>
        </div>
      </aside>
      <button type="button" class="panel-toggle launcher" data-testid="launcher" aria-label="展开大纲" title="展开大纲" aria-controls="outline-panel" hidden>${icon('open')}</button>`;
    shadow.append(sheet, frame);

    const panel = frame.querySelector('.panel');
    const handle = frame.querySelector('.resize-handle');
    const body = frame.querySelector('.body');
    const tree = frame.querySelector('.tree');
    const empty = frame.querySelector('.empty');
    const depthButton = frame.querySelector('.depth');
    const depthValue = frame.querySelector('.depth-value');
    const menu = frame.querySelector('#depth-menu');
    const roundPicker = frame.querySelector('.round-picker');
    const roundButton = frame.querySelector('.round-selector');
    const roundText = roundButton.querySelector('.round-text');
    const roundStatus = roundButton.querySelector('.round-status');
    const roundMenu = frame.querySelector('#round-menu');
    const roundItems = roundMenu.querySelector('.round-items');
    const historyAction = roundMenu.querySelector('.round-history-action');
    const historyStatus = roundPicker.querySelector('.round-history-status');
    const launcher = frame.querySelector('.launcher');
    const collapse = frame.querySelector('.collapse');
    const menuItems = [];
    const events = new AbortController();
    const listener = {signal: events.signal};
    let openedMenu = null;
    let rounds = [];
    let activeRoundAnswer = null;
    let activeRoundKey = null;
    let historyState;
    let selectedRoundIndex = -1;
    let answer = null;
    let roots = [];
    let depth = 2;
    let active = null;
    let followingReading = false;
    let pausedAt = null;
    let readingVisit = {};
    let readingBranches = new Set();
    let markedRow = null;
    let focusedRow = null;
    let rows = new Map();
    let visibleRows = [];
    let collapsed = null;
    let launcherHadFocus = false;
    let narrow = false;
    let width = 0;
    let minWidth = 0;
    let maxWidth = 0;
    let drag = null;
    let states = new WeakMap();
    let state = makeState();

    function makeState() {
      return {byElement: new WeakMap(), byPath: new Map(), focus: null, focusPath: null, scrollTop: 0};
    }

    function currentState() {
      if (!answer) return makeState();
      if (!states.has(answer)) states.set(answer, makeState());
      return states.get(answer);
    }

    function setDepthText() {
      depthValue.textContent = depth === 0 ? '所有层' : depth + '层';
      const label = '显示层级：' + depthValue.textContent;
      depthButton.title = label;
      depthButton.setAttribute('aria-label', label);
      menuItems.forEach((item, value) => {
        item.setAttribute('aria-checked', String(value === depth));
      });
    }

    function closeMenu(restoreFocus = false) {
      if (!openedMenu) return;
      const {button, popup} = openedMenu;
      openedMenu = null;
      popup.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      if (restoreFocus) button.focus({preventScroll: true});
    }

    function revealMenuItem(popup, item) {
      if (item === historyAction) return;
      const stickyHeight = popup === roundMenu && !historyAction.hidden ? historyAction.offsetHeight : 0;
      const top = item.offsetTop;
      if (top < popup.scrollTop + stickyHeight) popup.scrollTop = top - stickyHeight;
      else if (top + item.offsetHeight > popup.scrollTop + popup.clientHeight) {
        popup.scrollTop = top + item.offsetHeight - popup.clientHeight;
      }
    }

    // 两个单选菜单共用开合、方向键与焦点逻辑。只移动菜单内部滚动条，页面阅读位置不变。
    function bindMenu(button, popup) {
      function open() {
        closeMenu();
        openedMenu = {button, popup};
        popup.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        const checked = popup.querySelector('[aria-checked="true"]');
        const first = checked ? (checked.disabled ? null : checked) : popup.querySelector('button:enabled:not([hidden])');
        (first ?? popup).focus({preventScroll: true});
        const visible = checked ?? first;
        if (visible) revealMenuItem(popup, visible);
      }
      button.addEventListener('click', () => popup.hidden ? open() : closeMenu(true), listener);
      button.addEventListener('keydown', event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        event.stopPropagation();
        open();
      }, listener);
      popup.addEventListener('keydown', event => {
        if (event.key === 'Tab') { closeMenu(true); return; }
        if (event.key === 'Escape') {
          closeMenu(true);
        } else {
          const items = [...popup.querySelectorAll('button:enabled:not([hidden])')];
          if (!items.length) return;
          const index = items.indexOf(shadow.activeElement);
          let next;
          switch (event.key) {
            case 'ArrowDown': next = (index + 1) % items.length; break;
            case 'ArrowUp': next = index < 0 ? items.length - 1 : (index + items.length - 1) % items.length; break;
            case 'Home': next = 0; break;
            case 'End': next = items.length - 1; break;
            default: return;
          }
          items[next].focus({preventScroll: true});
          revealMenuItem(popup, items[next]);
        }
        event.preventDefault();
        event.stopPropagation();
      }, listener);
    }

    function resetDepth(value) {
      depth = value;
      states = new WeakMap();
      followingReading = false;
      pausedAt = active;
      readingVisit = {};
      setDepthText();
    }

    function applyDepth(value) {
      resetDepth(value);
      state = currentState();
      render();
    }

    function roundLabel(round, index) {
      const number = historyState === undefined ? index + 1 : round.number;
      const label = round.label || '提问';
      return number == null ? label : '第 ' + number + ' 轮 · ' + label;
    }

    function roundStatusText(round) {
      if (round.status === 'unmounted') return '未加载';
      if (round.status === 'unavailable') return '暂不可定位';
      return round.answer ? '' : '等待回答';
    }

    function setHistoryState(nextState) {
      const messages = {
        loading: '正在加载历史轮次…',
        incomplete: '历史轮次未补齐',
        locating: '正在定位轮次…',
        locateFailed: '暂时无法定位这轮',
      };
      historyState = nextState;
      historyAction.hidden = !['available', 'incomplete', 'loading', 'locateFailed'].includes(nextState);
      historyAction.textContent = nextState === 'loading' ? '取消加载' : '加载历史轮次';
      historyStatus.textContent = messages[nextState] ?? '';
    }

    function createRoundItem(index) {
      const item = document.createElement('button');
      item.type = 'button';
      item.tabIndex = -1;
      item.dataset.roundIndex = String(index);
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', 'false');
      const label = document.createElement('span');
      label.className = 'round-text';
      const status = document.createElement('span');
      status.className = 'round-status';
      item.append(label, status);
      roundItems.append(item);
      return item;
    }

    /**
     * 同步按会话顺序排列的提问及其回答，以及当前阅读的那一轮。
     * @param {Array<{prompt:HTMLElement|null,label:string,answer:HTMLElement|null,key?:string,number?:number|null,status?:'ready'|'pending'|'unmounted'|'unavailable'}>} nextRounds
     *   prompt、answer 为当前挂载的页面元素。label 是用纯文本展示的提问摘要。虚拟列表
     *   使用稳定的 key 保持焦点，number 为确认的从一开始的轮号，null 表示只显示摘要。
     *   ready 可直接跳转，pending 等待回答，unmounted 可请求控制器补载，unavailable 暂无定位依据。
     *   仅变更阅读位置时，请复用上一份列表引用。
     * @param {HTMLElement|null} activeAnswerElement 普通列表当前回答元素。未传活动轮时，
     *   优先显示最近的待回答轮，随后回退到首轮。
     * @param {{activeKey:string|null,state:'available'|'loading'|'complete'|'incomplete'|'locating'|'locateFailed'}} [history]
     *   虚拟列表的活动轮标识及操作状态。available 可开始补齐，loading 可取消，complete 表示已补齐，
     *   incomplete 可再次尝试，locating 正在定位回答，locateFailed 表示当前无法定位。
     */
    function setRounds(nextRounds, activeAnswerElement, history) {
      const changed = rounds !== nextRounds || (historyState === undefined) !== (history === undefined);
      const stateChanged = historyState !== history?.state;
      const activeKey = history?.activeKey ?? null;
      if (!changed && !stateChanged && activeRoundAnswer === activeAnswerElement && activeRoundKey === activeKey) return;
      const popupOpen = !roundMenu.hidden;
      const focus = shadow.activeElement;
      const focusIndex = popupOpen && focus?.dataset.roundIndex !== undefined
        ? Number(focus.dataset.roundIndex) : -1;
      const focusedRound = rounds[focusIndex];
      const scroll = roundMenu.scrollTop;
      roundItems.children[selectedRoundIndex]?.setAttribute('aria-checked', 'false');
      rounds = nextRounds;
      activeRoundAnswer = activeAnswerElement;
      activeRoundKey = activeKey;
      if (stateChanged) setHistoryState(history?.state);
      roundPicker.hidden = !rounds.length && history === undefined;
      if (roundPicker.hidden) {
        selectedRoundIndex = -1;
        if (popupOpen) closeMenu();
        roundItems.replaceChildren();
        if (focus === roundButton || focus === roundMenu || focus === historyAction || focusedRound) depthButton.focus({preventScroll: true});
        return;
      }

      if (changed) {
        rounds.forEach((round, index) => {
          const item = roundItems.children[index] ?? createRoundItem(index);
          const label = roundLabel(round, index);
          const status = roundStatusText(round);
          if (item.firstElementChild.textContent !== label) item.firstElementChild.textContent = label;
          if (item.lastElementChild.textContent !== status) item.lastElementChild.textContent = status;
          item.lastElementChild.hidden = !status;
          item.disabled = !round.answer && round.status !== 'unmounted';
          item.title = status ? label + '（' + status + '）' : label;
        });
        while (roundItems.children.length > rounds.length) roundItems.lastElementChild.remove();
      }
      const index = rounds.findIndex(round => (activeKey && round.key === activeKey)
        || (activeAnswerElement && round.answer === activeAnswerElement));
      const fallback = activeKey || activeAnswerElement ? -1
        : rounds.findLastIndex(round => round.status === 'pending' || (round.status === undefined && !round.answer));
      selectedRoundIndex = rounds.length ? Math.max(0, index < 0 ? fallback : index) : -1;
      const item = roundItems.children[selectedRoundIndex];
      item?.setAttribute('aria-checked', 'true');
      roundText.textContent = item?.firstElementChild.textContent ?? '历史轮次';
      roundStatus.textContent = item?.lastElementChild.textContent ?? '';
      roundStatus.hidden = !roundStatus.textContent;
      roundButton.title = item?.title ?? roundText.textContent;
      roundButton.setAttribute('aria-label', roundButton.title);

      if (popupOpen && (changed || stateChanged)) {
        // 优先用跨挂载保留的轮次标识找回键盘焦点。普通列表继续依靠提问或回答元素。
        let target;
        if (focusedRound) {
          const moved = rounds.findIndex(round => focusedRound.key ? round.key === focusedRound.key
            : (focusedRound.answer && round.answer === focusedRound.answer) || (focusedRound.prompt && round.prompt === focusedRound.prompt));
          const position = moved < 0 ? Math.min(focusIndex, rounds.length - 1) : moved;
          target = roundItems.children[position];
        } else if (focus === roundMenu || (focus === historyAction && historyAction.hidden)) {
          target = item;
        }
        if (target && !target.disabled) {
          if (target !== shadow.activeElement) target.focus({preventScroll: true});
          roundMenu.scrollTop = scroll;
          revealMenuItem(roundMenu, target);
        } else if (focusedRound || (focus === historyAction && historyAction.hidden)) {
          roundMenu.focus({preventScroll: true});
        }
      }
    }

    for (let value = 0; value <= 6; value++) {
      const item = document.createElement('button');
      item.type = 'button';
      item.tabIndex = -1;
      item.setAttribute('role', 'menuitemradio');
      item.dataset.depth = String(value);
      item.textContent = value === 0 ? '显示所有层' : '显示' + value + '层';
      item.addEventListener('click', () => {
        closeMenu(true);
        applyDepth(value);
        onDepth(value);
      }, listener);
      menu.append(item);
      menuItems.push(item);
    }
    setDepthText();
    bindMenu(depthButton, menu);
    bindMenu(roundButton, roundMenu);
    historyAction.addEventListener('click', () => onHistoryAction?.(), listener);
    roundItems.addEventListener('click', event => {
      const item = event.target.closest('button');
      const round = item && rounds[Number(item.dataset.roundIndex)];
      if (!round || item.disabled) return;
      closeMenu(true);
      onSelectRound(round.answer, round.key);
    }, listener);
    document.addEventListener('pointerdown', event => {
      if (!openedMenu && !launcherHadFocus) return;
      const path = event.composedPath();
      if (!path.includes(launcher)) launcherHadFocus = false;
      if (openedMenu && !path.includes(openedMenu.popup) && !path.includes(openedMenu.button)) {
        closeMenu();
      }
    }, {capture: true, signal: events.signal});
    // 站点替换整个顶栏时，浏览器会把已移除的入口焦点退回 body。记住此前焦点，
    // 便于重挂；用户已在站点其他控件上操作时，应尊重新的焦点位置。
    document.addEventListener('focusin', event => {
      if (event.target !== host) {
        launcherHadFocus = false;
        if (openedMenu) closeMenu();
      }
    }, {capture: true, signal: events.signal});
    launcher.addEventListener('focus', () => { launcherHadFocus = true; }, listener);
    launcher.addEventListener('blur', () => {
      queueMicrotask(() => {
        if (host.isConnected && shadow.activeElement !== launcher) launcherHadFocus = false;
      });
    }, listener);
    launcher.addEventListener('click', () => onCollapsed(false), listener);
    collapse.addEventListener('click', () => onCollapsed(true), listener);

    function clampWidth(value) {
      return Math.min(maxWidth, Math.max(minWidth, value));
    }

    function showWidth(value) {
      if (value === width) return;
      width = value;
      handle.setAttribute('aria-valuenow', String(value));
      handle.setAttribute('aria-valuetext', value + ' 像素');
    }

    /** 提交这一帧实际显示的宽度（CSS 像素），同时更新分隔线读数。拖动时只改
     * 宿主自己的 width，避免让每一行标题重新计算继承的 CSS 自定义属性。 */
    function setWidth(value) {
      const pixels = value + 'px';
      if (!host.hasAttribute('data-toolbar-launcher') && host.style.width !== pixels) {
        host.style.setProperty('width', pixels, 'important');
      }
      showWidth(value);
    }

    /**
     * 将同一个面板宿主放入宽屏分栏、分享工具栏或页面边缘，移动时保留树和键盘焦点。
     * @param {HTMLElement|null} anchor 要紧邻的聊天栏或分享按钮布局项。传 null 时放回 body，
     *   用于窄屏浮层、独立网格和没有分享按钮的页面。
     * @param {HTMLElement|null} dockRow 宽屏聊天栏所在的横向 flex 容器。中间可能隔有
     *   display:contents，此时宿主跟聊天栏使用同一个 DOM 父节点，排列方向则取自真正的 flex 行。
     */
    function placeHost(anchor, dockRow = null) {
      const parent = anchor?.isConnected ? anchor.parentElement : document.body;
      if (!parent) return;
      const inToolbar = Boolean(anchor && anchor.isConnected && !dockRow);
      const inFlow = Boolean(dockRow && anchor?.isConnected);
      let beforeAnchor = false;
      if (inToolbar || inFlow) {
        // RTL 或反向横排时仍紧邻锚点的物理右侧。
        const style = getComputedStyle(dockRow ?? parent);
        const reverseRow = style.display.includes('flex') && style.flexDirection === 'row-reverse';
        beforeAnchor = (style.direction === 'rtl') !== reverseRow;
      }
      const positioned = host.parentElement === parent &&
        (!(inToolbar || inFlow) || (beforeAnchor ? host.nextElementSibling : host.previousElementSibling) === anchor);
      const wasInToolbar = host.hasAttribute('data-toolbar-launcher');
      if (positioned && inToolbar === wasInToolbar && inFlow === host.hasAttribute('data-flow-dock')) return;

      const focused = shadow.activeElement ?? (!host.isConnected && launcherHadFocus &&
        document.activeElement === document.body ? launcher : null);
      host.toggleAttribute('data-toolbar-launcher', inToolbar);
      host.toggleAttribute('data-flow-dock', inFlow);
      if (inToolbar) host.style.removeProperty('width');
      else if (wasInToolbar && width > 0) setWidth(width);
      if (!positioned) {
        const before = inToolbar || inFlow ? (beforeAnchor ? anchor : anchor.nextSibling) : null;
        if (host.isConnected && typeof parent.moveBefore === 'function') parent.moveBefore(host, before);
        else parent.insertBefore(host, before);
      }
      if (focused && shadow.activeElement !== focused && !host.inert) focused.focus({preventScroll: true});
    }

    function widthAt(clientX) {
      // 以按下时的实际宽度为锚；即使指针越过限位再拖回，分隔线也回到指针所在位置。
      return clampWidth(drag.startWidth + Math.round(drag.startX - clientX));
    }

    function releaseDrag() {
      const currentDrag = drag;
      drag = null;
      handle.removeAttribute('data-dragging');
      if (handle.hasPointerCapture(currentDrag.pointerId)) handle.releasePointerCapture(currentDrag.pointerId);
      return currentDrag;
    }

    /**
     * 取消正在进行的指针拖动，释放捕获并通知控制器丢弃临时宽度。
     * 控制器可在切换会话或站点模态框打开时同步调用；重复调用不发出回调。
     * @returns {boolean} 当且仅当本次结束了一个拖动手势时返回 true。
     */
    function cancelResize() {
      if (!drag) return false;
      const previous = releaseDrag();
      showWidth(clampWidth(previous.startWidth));
      onWidthChange(width, 'cancel');
      return true;
    }

    handle.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || drag || handle.tabIndex < 0 || collapsed || host.inert) return;
      handle.setPointerCapture(event.pointerId);
      drag = {pointerId: event.pointerId, startX: event.clientX, startWidth: width, lastWidth: width, previewed: false, narrow};
      handle.setAttribute('data-dragging', '');
      handle.focus({preventScroll: true});
      event.preventDefault();
    }, listener);
    handle.addEventListener('pointermove', event => {
      if (drag?.pointerId !== event.pointerId) return;
      const next = widthAt(event.clientX);
      if (next === drag.lastWidth) return;
      drag.lastWidth = next;
      drag.previewed = true;
      onWidthChange(next, 'preview');
    }, listener);
    handle.addEventListener('pointerup', event => {
      if (drag?.pointerId !== event.pointerId) return;
      const next = widthAt(event.clientX);
      // 单击，或抵达边界后向外拖但没有产生宽度变化时，不写入用户偏好。
      if (next === clampWidth(drag.startWidth)) {
        if (drag.previewed) cancelResize();
        else releaseDrag();
        return;
      }
      releaseDrag();
      showWidth(next);
      onWidthChange(next, 'commit');
    }, listener);
    function onPointerLost(event) {
      if (drag?.pointerId === event.pointerId) cancelResize();
    }
    handle.addEventListener('pointercancel', onPointerLost, listener);
    handle.addEventListener('lostpointercapture', onPointerLost, listener);
    window.addEventListener('blur', cancelResize, listener);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && cancelResize()) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, {capture: true, signal: events.signal});
    handle.addEventListener('keydown', event => {
      if (drag || event.altKey || event.ctrlKey || event.metaKey || handle.tabIndex < 0) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      event.stopPropagation();
      const next = clampWidth(width + (event.key === 'ArrowLeft' ? 10 : -10));
      if (next !== width) {
        // 即时更新键盘基数，即使同一帧收到多个重复按键，每次仍能移动 10 像素。
        showWidth(next);
        onWidthChange(next, 'commit');
      }
    }, listener);

    function rememberFocus(row) {
      if (focusedRow && focusedRow !== row) focusedRow.dom.tabIndex = -1;
      focusedRow = row;
      if (!row) return;
      row.dom.tabIndex = 0;
      state.focus = row.node.element;
      state.focusPath = row.path;
    }

    // 只移动大纲内部的滚动条。在长树中让阅读位置或键盘焦点进入可见范围，
    // 同时保持正文滚动位置；行已经可见时不改变大纲的手动滚动位置。
    function revealRow(row) {
      if (!row?.dom || !body.clientHeight || panel.hidden) return;
      const rect = row.dom.getBoundingClientRect();
      const viewport = body.getBoundingClientRect();
      if (rect.top < viewport.top) body.scrollTop += rect.top - viewport.top;
      else if (rect.bottom > viewport.bottom) body.scrollTop += rect.bottom - viewport.bottom;
    }

    function focusRow(row) {
      if (!row) return;
      rememberFocus(row);
      row.dom.focus({preventScroll: true});
      revealRow(row);
    }

    function closestVisible(row) {
      while (row && !row.dom) row = row.parent;
      return row;
    }

    function markActive(reveal = true) {
      const next = closestVisible(rows.get(active)) ?? null;
      if (markedRow === next) return;
      markedRow?.dom?.removeAttribute('aria-current');
      next?.dom?.setAttribute('aria-current', 'location');
      markedRow = next;
      if (reveal) revealRow(next);
    }

    function toggle(row) {
      if (!row?.node.children.length) return;
      // 用阅读访问标记区分「刚刚折叠」和更早保存的手动偏好。滚回同一个标题时，
      // 它已经是一次新的访问，可以临时展开，离开后仍恢复这项偏好。
      const manual = {expanded: !row.expanded, visit: readingVisit};
      state.byElement.set(row.node.element, manual);
      state.byPath.set(row.path, manual);
      render();
    }

    function getReadingBranches() {
      const expanded = new Set();
      if (!followingReading) return expanded;
      const path = [];
      for (let row = rows.get(active); row; row = row.parent) path.push(row);
      for (const row of path.reverse()) {
        if (!row.node.children.length) continue;
        if (row.manual?.expanded === false && row.manual.visit === readingVisit) break;
        if (!row.baseExpanded) expanded.add(row.node.element);
      }
      return expanded;
    }

    function readingBranchesChanged() {
      const next = getReadingBranches();
      return next.size !== readingBranches.size || [...next].some(element => !readingBranches.has(element));
    }

    function createRow(row) {
      const dom = document.createElement('div');
      dom.className = 'row';
      dom.setAttribute('role', 'treeitem');
      dom.setAttribute('aria-label', row.node.label);
      dom.setAttribute('aria-level', String(row.level));
      dom.setAttribute('aria-posinset', String(row.siblingIndex + 1));
      dom.setAttribute('aria-setsize', String(row.groupSize));
      dom.tabIndex = -1;
      const guides = document.createElement('span');
      guides.className = 'guides';
      guides.setAttribute('aria-hidden', 'true');
      guides.style.width = 16 * (row.level - 1) + 'px';
      const marker = document.createElement('span');
      marker.setAttribute('aria-hidden', 'true');
      marker.className = row.node.children.length ? 'marker branch' : 'marker leaf';
      if (row.node.children.length) {
        marker.dataset.testid = 'toggle';
        marker.title = row.expanded ? '折叠分支' : '展开分支';
        dom.setAttribute('aria-expanded', String(row.expanded));
      }
      const label = document.createElement('span');
      label.className = 'label';
      label.dataset.testid = 'label';
      label.textContent = row.node.label;
      label.title = row.node.label;
      dom.append(guides, marker, label);
      return dom;
    }

    // 流式替换时，按父路径、标题及同名序号识别被原位重建的节点。
    function indexRows(nodes) {
      const indexed = new Map();
      function visit(siblings, parent) {
        const seen = new Map();
        siblings.forEach((node, siblingIndex) => {
          const occurrence = (seen.get(node.label) ?? 0) + 1;
          seen.set(node.label, occurrence);
          const path = (parent?.path ?? '') + JSON.stringify([node.label, occurrence]);
          const level = (parent?.level ?? 0) + 1;
          const row = {node, parent, level, path, siblingIndex, groupSize: siblings.length};
          indexed.set(node.element, row);
          visit(node.children, row);
        });
      }
      visit(nodes, null);
      return indexed;
    }

    function render(restoreScroll = body.scrollTop) {
      const hadFocus = tree.contains(shadow.activeElement);
      const previousMarker = markedRow?.node.element;
      const fragment = document.createDocumentFragment();
      visibleRows = [];
      markedRow = null;
      focusedRow = null;
      let fallbackFocus;
      for (const row of rows.values()) {
        row.dom = null;
        row.manual = state.byElement.get(row.node.element) ?? state.byPath.get(row.path);
        row.baseExpanded = row.manual?.expanded ?? (depth === 0 || row.level < depth);
        if (row.path === state.focusPath) fallbackFocus = row;
      }
      readingBranches = getReadingBranches();
      // 父行先于子行插入，只有父行可见且展开时才生成子行的 DOM。
      for (const row of rows.values()) {
        row.expanded = row.baseExpanded || readingBranches.has(row.node.element);
        if (row.parent && (!row.parent.dom || !row.parent.expanded)) continue;
        row.dom = createRow(row);
        row.position = visibleRows.length;
        row.dom.dataset.index = String(row.position);
        visibleRows.push(row);
        fragment.append(row.dom);
      }
      tree.replaceChildren(fragment);
      empty.hidden = roots.length > 0;
      empty.textContent = empty.hidden ? '' : answer ? '这条回答没有标题' : '等待回答';
      markActive(false);
      const preferred = closestVisible(rows.get(state.focus) ?? fallbackFocus) ?? markedRow ?? visibleRows[0];
      rememberFocus(preferred ?? null);
      body.scrollTop = restoreScroll;
      if (previousMarker !== markedRow?.node.element) revealRow(markedRow);
      if (hadFocus) preferred?.dom?.focus({preventScroll: true});
    }

    function rowForEvent(event) {
      const dom = event.target.closest?.('[role="treeitem"]');
      return dom && visibleRows[Number(dom.dataset.index)];
    }
    tree.addEventListener('focusin', event => {
      const row = rowForEvent(event);
      if (row) rememberFocus(row);
    }, listener);
    tree.addEventListener('click', event => {
      const row = rowForEvent(event);
      if (!row) return;
      focusRow(row);
      if (event.target.closest('[data-testid="toggle"]')) toggle(row);
      else onJump(row.node.element);
    }, listener);
    tree.addEventListener('keydown', event => {
      const row = rowForEvent(event);
      if (!row || event.altKey || event.metaKey || event.ctrlKey) return;
      switch (event.key) {
        case 'ArrowDown': focusRow(visibleRows[row.position + 1]); break;
        case 'ArrowUp': focusRow(visibleRows[row.position - 1]); break;
        case 'Home': focusRow(visibleRows[0]); break;
        case 'End': focusRow(visibleRows.at(-1)); break;
        case 'ArrowRight':
          if (!row.expanded) toggle(row);
          else if (row.node.children.length) focusRow(visibleRows[row.position + 1]);
          break;
        case 'ArrowLeft':
          if (row.node.children.length && row.expanded) toggle(row);
          else focusRow(row.parent);
          break;
        case 'Enter':
        case ' ': onJump(row.node.element); break;
        default: return;
      }
      event.preventDefault();
      event.stopPropagation();
    }, listener);

    /**
     * 应用控制器计算的页面布局。距离与宽度的单位均为视口 CSS 像素。
     * @param {object} layout 页面当前可用空间和显示状态。
     * @param {number} layout.top 面板顶部距视口顶部的距离。
     * @param {number} layout.bottom 面板底部距视口底部的距离。
     * @param {number} layout.right 面板右侧距视口右侧的距离。
     * @param {number} layout.width 在当前区域实际显示的宽度，已按布局约束夹紧。
     * @param {number} layout.minWidth 当前区域允许手柄调整到的最小宽度。
     * @param {number} layout.maxWidth 当前区域允许手柄调整到的最大宽度。
     * @param {boolean} layout.narrow 窄屏采用悬浮布局。
     * @param {boolean} layout.collapsed 收起后只显示重新打开面板的入口。
     * @param {boolean} layout.dark 当前 ChatGPT 页面是否使用深色主题。
     */
    function setLayout(layout) {
      if (drag && (drag.narrow !== layout.narrow || layout.collapsed)) cancelResize();
      narrow = layout.narrow;
      minWidth = layout.minWidth ?? layout.width;
      maxWidth = layout.maxWidth ?? layout.width;
      setWidth(layout.width);
      handle.setAttribute('aria-valuemin', String(minWidth));
      handle.setAttribute('aria-valuemax', String(maxWidth));
      const adjustable = minWidth < maxWidth && typeof onWidthChange === 'function';
      handle.setAttribute('aria-disabled', String(!adjustable));
      handle.tabIndex = adjustable ? 0 : -1;
      for (const key of ['top', 'bottom', 'right']) {
        if (!Number.isFinite(layout[key])) continue;
        const property = '--ro-' + key;
        const value = Math.max(0, layout[key]) + 'px';
        if (host.style.getPropertyValue(property) !== value) host.style.setProperty(property, value);
      }
      host.toggleAttribute('data-narrow', layout.narrow);
      host.toggleAttribute('data-dark', layout.dark);
      host.toggleAttribute('data-collapsed', layout.collapsed);
      if (collapsed !== layout.collapsed) {
        const oldFocus = shadow.activeElement;
        collapsed = layout.collapsed;
        panel.hidden = collapsed;
        launcher.hidden = !collapsed;
        if (collapsed) {
          closeMenu();
          if (panel.contains(oldFocus)) launcher.focus({preventScroll: true});
        } else {
          revealRow(markedRow);
          if (oldFocus === launcher) depthButton.focus({preventScroll: true});
        }
      }
    }

    /**
     * 同步当前回答、标题树和正文阅读位置。开始跟随后，临时展开当前标题及其祖先，
     * 同一标题内保留刚做出的手动折叠。临时展开路径变化时才需要为阅读位置重绘树。
     * @param {object} snapshot 控制器在当前阅读帧生成的大纲快照。
     * @param {HTMLElement|null} snapshot.answer 回答元素，隔离手动展开、滚动和键盘位置。暂无回答时为 null。
     * @param {object[]} snapshot.roots 只读标题树，节点含原始元素 element、文本 label、树深 level 和 children。
     * @param {number} snapshot.depth 层级预设。0 表示所有层，1～6 按实际树深计算，允许跳过 HTML 标题级别。
     * @param {HTMLElement|null} snapshot.active 当前阅读的原始标题元素。暂无标题时为 null。
     * @param {boolean} snapshot.navigated 本次更新包含正文滚动或成功的大纲跳转。用于开始跟随，
     *   首次加载和普通页面刷新只同步高亮。重设层级后，需导航到另一个标题才恢复跟随。
     */
    function setOutline(snapshot) {
      const nextDepth = Number.isInteger(snapshot.depth) && snapshot.depth >= 0 && snapshot.depth <= 6 ? snapshot.depth : 2;
      const changedAnswer = answer !== snapshot.answer;
      const changedRoots = roots !== snapshot.roots;
      const changedDepth = depth !== nextDepth;
      const previousPath = changedRoots && rows.get(active)?.path;
      if (changedRoots) rows = indexRows(snapshot.roots);
      // 原位替换的标题仍属于同一次阅读，保留这次手动折叠和层级预设暂停的位置。
      const replacedActive = !changedAnswer && previousPath && !active.isConnected
        && previousPath === rows.get(snapshot.active)?.path;
      const changedActive = changedAnswer || (active !== snapshot.active && !replacedActive);
      const wasFollowing = followingReading;
      if (changedAnswer) state.scrollTop = body.scrollTop;
      if (changedDepth) resetDepth(nextDepth);
      else if (changedActive) readingVisit = {};
      if (replacedActive && pausedAt === active) pausedAt = snapshot.active;
      answer = snapshot.answer;
      active = snapshot.active;
      roots = snapshot.roots;
      if (!active) {
        followingReading = false;
        pausedAt = null;
      } else if (!changedDepth && snapshot.navigated && active !== pausedAt) {
        followingReading = true;
        pausedAt = null;
      }
      if (changedDepth || changedAnswer) state = currentState();
      const changedTree = changedAnswer || changedRoots || changedDepth;
      const changedBranches = !changedTree && (changedActive || followingReading !== wasFollowing) && readingBranchesChanged();
      if (changedTree || changedBranches) {
        render(changedAnswer ? state.scrollTop : body.scrollTop);
      } else markActive();
    }

    /** 卸载内容脚本时调用。断开菜单及页面监听，移除整个宿主；重复调用安全。 */
    function destroy() {
      cancelResize();
      events.abort();
      host.remove();
    }
    render();
    return {host, placeHost, setLayout, setWidth, setRounds, setOutline, cancelResize, destroy};
  };
})();
