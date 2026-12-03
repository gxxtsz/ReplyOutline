(() => {
  'use strict';

  const minPanelWidth = 200;
  const minConversationWidth = 640;
  const narrowWidth = 920;
  const composerSelector = '#prompt-textarea,[data-testid="composer"],[contenteditable="true"][role="textbox"],textarea,form';
  const barSelector = 'header,[role="banner"],#page-header,' + composerSelector;

  /** 从消息区向外找承载正文和输入框的布局栏。在左右分栏的共同父级前停下，
   * 这样加宽右侧留白时，左侧会话列表和相邻工作区能保持自己的宽度。 */
  function findLane(main) {
    // 登录态工作区通过多层 display:contents 把 main 放进侧栏所在的 flex 行。
    // 包裹层没有可测量的盒子，按兄弟矩形推断会越过它，误选到 body。
    const surface = main.closest('main[data-app-shell-main-surface]');
    if (surface) return surface;
    // 公开分享页把侧栏和正文放在独立的文档网格中，中间还有 display:contents。
    // 网格可按视口显式定宽，给 body 留白不会改变正文。直接停靠在已标明的聊天栏。
    const conversation = main.closest('main[data-slot="conversation"]');
    if (conversation) return conversation;
    let lane = main;
    while (lane !== document.body && lane.parentElement) {
      const parent = layoutParent(lane);
      if (!parent) break;
      const rect = lane.getBoundingClientRect();
      const beside = [...layoutItems(parent)].some(sibling => {
        if (sibling === lane || sibling.id === 'reply-outline') return false;
        const box = sibling.getBoundingClientRect();
        return box.width > 48 && box.height > Math.min(240, innerHeight / 2)
          && Math.min(rect.bottom, box.bottom) - Math.max(rect.top, box.top) > 80
          && (box.right <= rect.left + 2 || box.left >= rect.right - 2);
      });
      if (beside || findDockRow(lane, parent) || getComputedStyle(lane).position === 'fixed') break;
      lane = parent;
    }
    return lane;
  }

  /** 找到实际分配聊天栏宽度的父盒子。display:contents 的子项直接参与上层排版。 */
  function layoutParent(node) {
    let parent = node.parentElement;
    while (parent && getComputedStyle(parent).display === 'contents') parent = parent.parentElement;
    return parent;
  }

  /** 遍历参与同一父盒子布局的子项。原生侧栏或页面切换容器也可能包在无盒子的节点里。 */
  function* layoutItems(parent) {
    for (const child of parent.children) {
      if (getComputedStyle(child).display === 'contents') yield* layoutItems(child);
      else yield child;
    }
  }

  /** 仅在可伸缩的单行聊天栏旁插入大纲。显式网格、固定定位和有列间距的布局沿用独立停靠。 */
  function findDockRow(node, parent = layoutParent(node)) {
    if (!parent) return null;
    const style = getComputedStyle(parent);
    if (!style.display.includes('flex') || !style.flexDirection.startsWith('row')
      || style.flexWrap !== 'nowrap' || parseFloat(style.columnGap) > 0) return null;
    const item = getComputedStyle(node);
    if (item.position === 'fixed' || item.position === 'absolute' || item.order !== '0'
      || Number(item.flexGrow) <= 0 || Number(item.flexShrink) <= 0) return null;
    return parent;
  }

  function darkTheme(main) {
    for (const node of [main.closest('[data-theme],.dark,.light'), document.documentElement, document.body]) {
      if (!node) continue;
      const theme = node.getAttribute('data-theme');
      if (theme === 'dark' || node.classList.contains('dark')) return true;
      if (theme === 'light' || node.classList.contains('light')) return false;
    }
    const scheme = getComputedStyle(main).colorScheme;
    if (scheme === 'dark' || scheme === 'light') return scheme === 'dark';
    return matchMedia('(prefers-color-scheme: dark)').matches;
  }

  /** 管理页面上的停靠间距。所有临时标记跟随活动会话拆除，页面原有的行内宽度和定位不被改写。
   * @param {Function} onResize 会话栏尺寸或系统主题变化时调度下一次布局。
   * @returns {{update: Function, previewWidth: Function, clear: Function, destroy: Function}}
   * update 重新测量，previewWidth 使用最近测量结果调整宽度，clear 释放占位，destroy 同时结束监听。 */
  function createDockLayout(onResize) {
    let lane = null;
    let composerLane = null;
    let flowHost = null;
    let reserved = 0;
    let bounds = null;
    let fixed = [];
    let latest = null;
    let previewing = false;
    const observedWidths = new Map();
    const sizes = new ResizeObserver(entries => {
      // 浏览器已在本次布局中计算了这些尺寸。只比较宽度，换行引起的高度变化不需重新量横向空间。
      let changed = false;
      for (const entry of entries) {
        if (!observedWidths.has(entry.target)) continue;
        const previous = observedWidths.get(entry.target);
        const width = entry.borderBoxSize[0]?.inlineSize ?? entry.contentRect.width;
        observedWidths.set(entry.target, width);
        if (previous === null || Math.abs(previous - width) < 0.5 || entry.target === composerLane) continue;
        if (entry.target === lane && (previewing || (reserved && bounds
          && Math.abs(width - (bounds.right - bounds.left - reserved)) < 1))) continue;
        changed = true;
      }
      if (changed) {
        bounds = null;
        onResize();
      }
    });
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', onResize);

    function releaseFixed(node) {
      node.removeAttribute('data-reply-outline-fixed');
      node.style.removeProperty('--reply-outline-fixed-width');
      node.style.removeProperty('--reply-outline-fixed-left');
    }

    function observeLane() {
      const peers = new Set([lane]);
      // display:contents 没有尺寸。分享页可把侧栏、正文及页脚分别包在这种节点中。
      const parent = layoutParent(lane);
      if (parent) {
        peers.add(parent);
        for (const sibling of layoutItems(parent)) {
          if (sibling.id !== 'reply-outline' && !sibling.contains(lane)) peers.add(sibling);
        }
      }
      for (const node of observedWidths.keys()) {
        if (peers.has(node)) continue;
        sizes.unobserve(node);
        observedWidths.delete(node);
      }
      for (const node of peers) {
        if (observedWidths.has(node)) continue;
        observedWidths.set(node, null);
        sizes.observe(node, {box: 'border-box'});
      }
    }

    function releaseDock(node, attribute) {
      if (!node) return;
      node.removeAttribute(attribute);
      for (const key of ['--reply-outline-gap', '--reply-outline-cap', '--reply-outline-margin']) node.style.removeProperty(key);
    }

    function reserve(node, attribute, gap, cap) {
      if (!node) return;
      if (!gap) {
        if (node.hasAttribute(attribute)) releaseDock(node, attribute);
        return;
      }
      if (!node.hasAttribute(attribute)) node.style.setProperty('--reply-outline-margin', getComputedStyle(node).marginRight);
      node.style.setProperty('--reply-outline-cap', cap);
      node.style.setProperty('--reply-outline-gap', gap + 'px');
      node.setAttribute(attribute, '');
    }

    function clear() {
      sizes.disconnect();
      observedWidths.clear();
      for (const bar of fixed) releaseFixed(bar.node);
      fixed = [];
      flowHost?.removeAttribute('data-flow-dock');
      flowHost = null;
      lane?.removeAttribute('data-reply-outline-flex-lane');
      releaseDock(lane, 'data-reply-outline-dock');
      releaseDock(composerLane, 'data-reply-outline-composer-dock');
      lane = null;
      composerLane = null;
      reserved = 0;
      bounds = null;
      latest = null;
      previewing = false;
    }

    /** 测量停靠前的聊天区左右边界，单位为视口 CSS 像素。同一手势内沿用自然尺寸，
     * 当视口或站点分栏改变时，临时撤去上次的宽度限制，再在同一帧应用新布局。 */
    function measureLane(viewportRight) {
      const rect = lane.getBoundingClientRect();
      const right = Math.min(viewportRight, rect.right + reserved);
      if (reserved && bounds && bounds.viewportRight === viewportRight
        && bounds.left === Math.max(0, rect.left) && Math.abs(bounds.right - right) < 1) return bounds;
      // 兄弟列本身就占宽。窗口或原生导航变宽时，测自然宽度须同时释放这种占位，
      // 否则 920px 断点和拖动上限会把已展开的大纲宽度再扣一次。
      const inFlow = flowHost?.hasAttribute('data-flow-dock');
      const hasMargin = lane.hasAttribute('data-reply-outline-dock');
      if (inFlow) flowHost.removeAttribute('data-flow-dock');
      if (hasMargin) lane.removeAttribute('data-reply-outline-dock');
      const natural = reserved ? lane.getBoundingClientRect() : rect;
      if (inFlow) flowHost.setAttribute('data-flow-dock', '');
      if (hasMargin) lane.setAttribute('data-reply-outline-dock', '');
      bounds = { left: Math.max(0, natural.left), right: Math.min(viewportRight, natural.right), viewportRight };
      return bounds;
    }

    // 以下计算只使用已测量的数字。固定栏保留原来的左右留白和居中方式。
    function fitFixedBars(gap) {
      const {left, right} = bounds;
      const available = right - left - gap;
      for (const bar of fixed) {
        const overlaps = bar.centered || bar.end > right - gap;
        let width = overlaps ? Math.min(bar.rect.width, Math.max(1, available - 2 * bar.inset)) : bar.rect.width;
        let x = bar.rect.left;
        // 整个工作区共用的顶栏在内部给左侧导航占位；保持原始左缘，只调整它的右边界。
        if (bar.spansNavigation) width = Math.max(1, Math.min(bar.rect.right, right - gap) - x);
        else if (bar.centered) x = left + (available - width) / 2;
        else if (overlaps) x = Math.max(left, Math.min(bar.start, right - gap - width));
        const zeroLeft = bar.zeroLeft + (width - bar.rect.width) * bar.shiftPerPixel;
        bar.node.style.setProperty('--reply-outline-fixed-width', width + 'px');
        bar.node.style.setProperty('--reply-outline-fixed-left', (x - zeroLeft) + 'px');
      }
    }

    // 只在完整布局中查找固定栏并读取原生几何。批量去掉上一轮校准，再按阶段统一读写。
    function measureFixedBars(anchors, areaLeft, areaRight) {
      for (const bar of fixed) releaseFixed(bar.node);
      fixed = [];
      if (!reserved) return;
      const candidates = new Set();
      for (const anchor of anchors) {
        for (let node = anchor; node && node !== document.body; node = node.parentElement) {
          if (node === lane || node.contains(lane)) break;
          if (getComputedStyle(node).position === 'fixed') candidates.add(node);
        }
      }
      for (const node of candidates) {
        if ([...candidates].some(other => other !== node && other.contains(node))) continue;
        const rect = node.getBoundingClientRect();
        const areaWidth = areaRight - areaLeft;
        if (rect.width < areaWidth * 0.42 || rect.right <= areaLeft || rect.left >= areaRight) continue;
        // Chromium 中视口固定栏的 offsetParent 为 null；transform 等建立的固定定位
        // 包含块则会作为 offsetParent 返回。已经在停靠栏内正确定位的输入框保留其
        // 原生自适应，否则缩小大纲时输入框会被锁在拖动开始时的宽度。
        const container = node.offsetParent;
        if (container && (lane.contains(container) || composerLane?.contains(container))
          && rect.left >= areaLeft - 1 && rect.right <= areaRight - reserved + 1) continue;
        const start = Math.max(areaLeft, rect.left);
        const end = Math.min(areaRight, rect.right);
        const centered = Math.abs(start + end - areaLeft - areaRight) < 48;
        if (!centered && end <= areaLeft + minConversationWidth) continue;
        const inset = Math.max(0, Math.min(start - areaLeft, areaRight - end, 16));
        const style = getComputedStyle(node);
        const spansNavigation = node.matches('[data-app-shell-titlebar]') && rect.left < areaLeft - 1;
        fixed.push({node, rect, start, end, inset, centered, spansNavigation, shiftPerPixel: 0,
          transformed: style.transform !== 'none' || style.translate !== 'none' || style.rotate !== 'none' || style.scale !== 'none'});
      }
      for (const bar of fixed) {
        bar.node.style.setProperty('--reply-outline-fixed-width', bar.rect.width + 'px');
        bar.node.style.setProperty('--reply-outline-fixed-left', '0px');
        bar.node.setAttribute('data-reply-outline-fixed', '');
      }
      for (const bar of fixed) bar.zeroLeft = bar.node.getBoundingClientRect().left;
      // translateX(-50%) 等百分比变换会随栏宽移动原点。只为使用变换的栏多测一次，
      // 以两次测量的差得到每变宽 1px 的平移量。正式拖动中即可直接算出 left。
      const transformed = fixed.filter(bar => bar.transformed);
      for (const bar of transformed) bar.node.style.setProperty('--reply-outline-fixed-width', (bar.rect.width + 64) + 'px');
      for (const bar of transformed) {
        bar.shiftPerPixel = (bar.node.getBoundingClientRect().left - bar.zeroLeft) / 64;
      }
      fitFixedBars(reserved);
    }

    /** 测量会话栏的可用宽度并应用宽屏停靠或窄屏弹层。
     * @param {HTMLElement} main 活动聊天主区。
     * @param {{wideCollapsed:boolean,wideWidth:number,narrowWidth:number}} settings 宽屏收起偏好与
     * 两种模式各自的目标宽度（CSS 像素）。拖动时调用方只替换正在预览的那一项。
     * @param {boolean} narrowOpen 当前窗口临时展开窄屏面板的状态。
     * @param {object} panel 大纲视图。先将宿主挂入对应布局并应用宽度，再测固定顶栏及输入框；
     *   在普通文档流中的正文和输入框会由浏览器与聊天栏一起重排。
     * @returns {object} 相对视口的位置、显示状态、实际宽度 width 和当前可以拖到的
     * minWidth、maxWidth。缩小窗口仅限制本次布局，不会写回目标宽度。 */
    function update(main, settings, narrowOpen, panel) {
      const next = findLane(main);
      if (next !== lane) {
        clear();
        lane = next;
      }
      previewing = false;
      observeLane();
      const root = document.documentElement;
      // 分享页使用 scrollbar-gutter: stable。部分 Chromium 版本的 clientWidth 包含
      // 预留槽，但 position: fixed 的面板以槽的内缘为界；停靠和面板必须用同一右缘。
      const viewportRight = getComputedStyle(root).scrollbarGutter.includes('stable')
        ? Math.min(root.clientWidth, root.getBoundingClientRect().right + window.scrollX) : root.clientWidth;
      const { left, right: rightEdge } = measureLane(viewportRight);
      const available = rightEdge - left;
      const narrow = available < narrowWidth;
      const collapsed = narrow ? !narrowOpen : settings.wideCollapsed;
      const maxWidth = Math.max(1, Math.floor(available - (narrow ? 16 : minConversationWidth)));
      const minWidth = Math.min(minPanelWidth, maxWidth);
      const preferred = narrow ? settings.narrowWidth : settings.wideWidth;
      const width = Math.max(minWidth, Math.min(preferred, maxWidth));
      const gap = narrow || collapsed ? 0 : width;
      const row = gap ? findDockRow(lane) : null;
      lane.toggleAttribute('data-reply-outline-flex-lane', Boolean(row));
      if (row) panel.placeHost(lane, row);
      else panel.placeHost(collapsed ? globalThis.ReplyOutline.findShareAnchor(main) : null);
      flowHost = row ? panel.host : null;
      panel.setWidth(width);
      // 显式定宽的网格也要服从同一边界，防止正文或独立表单伸入面板下面。
      const cap = Math.max(0, available) + 'px';
      reserve(lane, 'data-reply-outline-dock', row ? 0 : gap, cap);
      // 分享页的输入栏与 main 分属两个 sticky 网格单元。给同一文档中的输入栏
      // 同样的横向边界，它就能继续用自己的自动外边距将原生表单居中。
      const documentLayout = lane.closest('[data-testid="ds-document-layout"]');
      const footer = documentLayout?.querySelector('footer[data-ds-composer]');
      const nextComposerLane = footer && !lane.contains(footer) ? footer : null;
      if (nextComposerLane !== composerLane) releaseDock(composerLane, 'data-reply-outline-composer-dock');
      composerLane = nextComposerLane;
      reserve(composerLane, 'data-reply-outline-composer-dock', gap, cap);
      reserved = gap;
      const bars = [...document.querySelectorAll(barSelector)];
      measureFixedBars(bars, left, rightEdge);
      let top = 0;
      let bottom = 0;
      if (narrow) {
        // 临时面板限于顶栏和输入框之间，横屏或软键盘缩小时也保留关闭入口。
        for (const bar of bars) {
          const box = bar.getBoundingClientRect();
          if (!box.height || box.right <= left || box.left >= rightEdge) continue;
          if (bar.matches('header,[role="banner"],#page-header') && box.top <= 8 && box.bottom < innerHeight / 3) {
            top = Math.max(top, box.bottom);
          } else if (bar.matches(composerSelector) && box.top > innerHeight / 2 && box.top < innerHeight) {
            bottom = Math.max(bottom, innerHeight - box.top);
          }
        }
        top += 6;
        bottom += 6;
      }
      latest = { narrow, collapsed, width, minWidth, maxWidth,
        top, bottom, right: Math.max(0, viewportRight - rightEdge) + (narrow ? 8 : 0), dark: darkTheme(main) };
      return latest;
    }

    /** 只预览已展开面板的宽度。宽屏同步调整正文、独立页脚和已校准的固定栏，
     * 窄屏只调整浮层。这里不扫描页面、不读样式或几何，也不临时撤下停靠规则。
     * @param {object} layout 最近一次 update 或 previewWidth 返回的布局。
     * @param {number} wantedWidth 指针手势请求的 CSS 像素宽度，按已知边界夹紧。
     * @returns {object|null} 调整后的布局；元素或测量失效时返回 null，调用方须完整 update。 */
    function previewWidth(layout, wantedWidth) {
      if (!bounds || !layout || latest !== layout || layout.collapsed || !lane.isConnected ||
          (composerLane && !composerLane.isConnected) || fixed.some(bar => !bar.node.isConnected)) return null;
      previewing = true;
      const width = Math.max(layout.minWidth, Math.min(wantedWidth, layout.maxWidth));
      if (width === layout.width) return layout;
      if (!layout.narrow) {
        reserved = width;
        // 正常 flex 布局只由宿主 width 驱动。只有独立网格需要同步写显式占位。
        if (!flowHost) lane.style.setProperty('--reply-outline-gap', width + 'px');
        composerLane?.style.setProperty('--reply-outline-gap', width + 'px');
        fitFixedBars(width);
      }
      latest = {...layout, width};
      return latest;
    }

    return { update, previewWidth, clear, destroy() { clear(); media.removeEventListener('change', onResize); } };
  }

  Object.assign(globalThis.ReplyOutline ??= {}, { createDockLayout, minPanelWidth });
})();
