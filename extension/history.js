(() => {
  'use strict';

  const api = globalThis.ReplyOutline;
  const scanTimeout = 60_000;
  const windowTimeout = 2_500;
  const locateTimeout = 8_000;
  const positionTolerance = 2;

  const saveRow = row => ({key: row.key, label: row.label, top: row.top, answered: Boolean(row.answer)});
  const identified = rows => rows.length > 0 && rows.every(row => row.key && row.prompt)
    && new Set(rows.map(row => row.key)).size === rows.length;

  /** 以共同提问为锚对齐两段连续历史。负偏移表示网页挂载了缓存前面的提问。
   * @param {{key:string}[]} previous 已确认的连续片段。
   * @param {{key:string}[]} incoming 当前窗口内按页面顺序排列的提问。
   * @returns {number|null} 当前窗口首条提问在旧片段中的相对位置。没有交集时返回 null。 */
  function alignment(previous, incoming) {
    const positions = new Map(previous.map((row, index) => [row.key, index]));
    const firstCommon = incoming.findIndex(row => positions.has(row.key));
    return firstCommon < 0 ? null : positions.get(incoming[firstCommon].key) - firstCommon;
  }

  /** 用共同提问对齐后，核对同一位置是否出现不同的提问标识。
   * 窗口变短只代表暂时少见了一部分轮次，不能作为切换版本的证据。 */
  function hasBranchChange(previous, incoming, offset) {
    return incoming.some((row, index) => {
      const old = previous[offset + index];
      return old && old.key !== row.key;
    });
  }

  /** 维护当前会话中已确认连续的轮次。仅保存提问标识、摘要及定位估算值，
   * 页面节点只来自本次窗口，旧节点卸载后不会由索引继续引用。
   * @returns {{update:Function,commit:Function,list:Function,entries:Function,isComplete:Function}}
   * update 合并正常阅读时的窗口，commit 核对并提交扫描结果，list 为面板生成可跳转状态。 */
  function createRoundHistory() {
    let records = [];
    let fromStart = false;
    let complete = false;

    function update(snapshot) {
      const {rounds, atStart, atEnd} = snapshot;
      if (!identified(rounds)) return false;
      const offset = alignment(records, rounds);
      if (offset === null) {
        // 非相邻窗口没有证据能接在一起。保留已知索引，等待再次看到公共提问或会话起点。
        if (records.length && !atStart && !complete) return false;
        records = rounds.map(saveRow);
        fromStart = atStart;
        complete = fromStart && atEnd;
        return true;
      }

      const windowEnd = offset + rounds.length;
      const changedBranch = hasBranchChange(records, rounds, offset);
      const prefix = records.slice(0, Math.max(0, offset));
      const tail = changedBranch ? [] : records.slice(windowEnd);
      const incoming = rounds.map((row, index) => {
        const old = records[offset + index];
        const next = saveRow(row);
        if (old?.key === row.key && (!row.pending || tail.length > 0)) next.answered ||= old.answered;
        return next;
      });
      const next = [...prefix, ...incoming, ...tail];
      if (new Set(next.map(row => row.key)).size !== next.length) return false;
      // 视口能滚到的底部可能随历史逐段加载而变化。若后面还有已知提问，保留后续轮次并等待重新核对。
      const atKnownEnd = atEnd && tail.length === 0;
      const stillComplete = complete && !atEnd && !changedBranch && offset >= 0 && windowEnd <= records.length;
      records = next;
      // 虚拟列表也可能临时把已有的中间窗口放到滚动区顶部。沿用共同提问所在的位置。
      fromStart = (fromStart && offset >= 0) || (atStart && offset <= 0);
      complete = fromStart && (atKnownEnd || stillComplete);
      return true;
    }

    /** 提交从会话顶部开始的扫描结果。若与缓存对齐后只得到较短的同一版本，
     * 保留所有已知轮次，并让调用方提示这次未补齐。含明确分支差异的结果可以替换旧索引。
     * @param {{key:string,label:string,top:number,answered:boolean}[]} entries 扫描确认的有序轮次。
     * @returns {boolean} 是否更新了索引并确认完整。 */
    function commit(entries) {
      const offset = alignment(records, entries);
      const missesKnownTurns = offset !== null
        && ((fromStart && offset > 0) || offset + entries.length < records.length);
      if (missesKnownTurns && !hasBranchChange(records, entries, offset)) {
        complete = false;
        return false;
      }
      records = entries;
      fromStart = complete = true;
      return true;
    }

    function list(snapshot, connected) {
      const loaded = new Map(snapshot.rounds.map(row => [row.key, row]));
      const source = connected ? records : snapshot.rounds;
      return source.map((entry, index) => {
        const row = connected ? loaded.get(entry.key) : entry;
        const pending = row?.pending && index === source.length - 1;
        const status = row?.answer ? 'ready' : pending ? 'pending'
          : entry.answered ? 'unmounted' : 'unavailable';
        return {
          key: entry.key, label: row?.label ?? entry.label, number: connected && fromStart ? index + 1 : null,
          prompt: row?.prompt ?? null, answer: row?.answer ?? null, status
        };
      });
    }

    return {
      update, commit, list,
      entries: () => records,
      isComplete: () => complete
    };
  }

  const delay = () => new Promise(resolve => setTimeout(resolve, 45));
  const close = (a, b) => Math.abs(a - b) <= positionTolerance;
  const maximum = root => Math.max(0, root.scrollHeight - root.clientHeight);
  const scroll = (root, top) => root.scrollTo({top, behavior: 'instant'});

  /** 等站点将滚动位置对应的虚拟轮次挂载。只采纳两次相邻采样中顺序和位置稳定、
   * 且确实与当前视口相交的窗口。路由、滚动容器或操作失效时立刻停止等待。 */
  async function settledWindow(session, deadline, stableFor = 40) {
    let previous;
    while (session.valid() && performance.now() < deadline) {
      const snapshot = session.read();
      const top = session.root.scrollTop;
      const rows = snapshot?.rounds;
      if (snapshot?.scrollRoot === session.root && identified(rows)
        && rows.some(row => row.top < top + session.root.clientHeight && row.bottom > top)) {
        if (previous && close(top, previous.top) && snapshot.atStart === previous.snapshot.atStart
          && snapshot.atEnd === previous.snapshot.atEnd && rows.length === previous.snapshot.rounds.length
          && rows.every((row, i) => {
            const old = previous.snapshot.rounds[i];
            return row.key === old.key && close(row.top, old.top) && close(row.bottom, old.bottom);
          })) {
          if (performance.now() - previous.since >= stableFor) return snapshot;
        } else {
          previous = {snapshot, top, since: performance.now()};
        }
      } else {
        previous = null;
      }
      await delay();
    }
    return null;
  }

  async function moveToWindow(session, top, deadline) {
    if (!session.valid()) return null;
    scroll(session.root, top);
    return settledWindow(session, Math.min(deadline, performance.now() + windowTimeout));
  }

  /** 在恢复原位置或跳到回答后等待页面重新量高。若用户已经接管或页面不可识别，
   * 返回 null，由调用方停止补偿或提示定位失败。 */
  function waitForHistoryWindow(session) {
    return settledWindow(session, performance.now() + windowTimeout, 140);
  }

  /** 通过页面的原生滚动容器按顺序加载历史。相邻窗口须共享已确认的提问，
   * 缺少交集时缩小步长重试。仅在起点和终点都得到验证时返回完整索引。
   * @param {{root:HTMLElement,read:Function,valid:Function}} session read 读取最新窗口，
   * valid 校验当前操作仍属于原会话及滚动容器。
   * @returns {Promise<Array<{key:string,label:string,top:number,answered:boolean}>|null>}
   * 超时、中断或发现分支冲突时返回 null，调用方保留之前确认的内容。 */
  async function scanRoundHistory(session) {
    const {root} = session;
    const deadline = performance.now() + scanTimeout;
    let snapshot = await moveToWindow(session, 0, deadline);
    // 跳到尚未测量的页首后，页面可能按已知高度重新校正滚动位置。
    for (let retry = 0; !snapshot?.atStart && session.valid() && retry < 2; retry++) {
      snapshot = await moveToWindow(session, 0, deadline);
    }
    if (!snapshot?.atStart) return null;

    const entries = snapshot.rounds.map(saveRow);
    const positions = new Map(entries.map((entry, index) => [entry.key, index]));
    let lastTop = root.scrollTop;
    let retryDistance = null;
    while (!snapshot.atEnd && session.valid() && performance.now() < deadline) {
      // 超长回答已包含在当前行内，可以跳到该行尾部附近，再继续查找下一轮。
      const halfView = Math.max(1, root.clientHeight / 2);
      const nextTop = Math.min(maximum(root), lastTop + (retryDistance
        ?? Math.max(halfView, snapshot.rounds.at(-1).bottom - halfView - lastTop)));
      if (nextTop <= lastTop + 0.5) return null;
      const next = await moveToWindow(session, nextTop, deadline);
      if (!next) return null;
      const common = next.rounds.findIndex(row => positions.has(row.key));
      if (common < 0) {
        retryDistance = (nextTop - lastTop) / 2;
        if (retryDistance < 1 || !(await moveToWindow(session, lastTop, deadline))) return null;
        continue;
      }

      const offset = positions.get(next.rounds[common].key) - common;
      if (offset < 0 || next.rounds.some((row, i) => entries[offset + i]
        ? entries[offset + i].key !== row.key : positions.has(row.key))) return null;
      if (next.atEnd && offset + next.rounds.length < entries.length) return null;
      for (const [i, row] of next.rounds.entries()) {
        const index = offset + i;
        const entry = saveRow(row);
        if (entries[index] && !row.pending) entry.answered ||= entries[index].answered;
        entries[index] = entry;
        positions.set(entry.key, index);
      }
      const actualTop = root.scrollTop;
      if (!next.atEnd && actualTop <= lastTop + 0.5) return null;
      snapshot = next;
      lastTop = actualTop;
      retryDistance = null;
    }
    return snapshot.atEnd && session.valid() ? entries : null;
  }

  /** 重新挂载一轮。保存的像素位置仅用于先估计滚到哪里，
   * 实际跳转必须在当前窗口中找到相同提问标识，由调用方核对回答仍可用。
   * @param {{root:HTMLElement,read:Function,valid:Function}} session 与扫描相同的会话校验。
   * @param {{key:string,top:number}[]} entries 已知的连续片段。
   * @param {string} key 目标提问的稳定标识。
   * @param {boolean} [withAnswer=false] 点击轮次时等待回答挂载，恢复阅读位置时只需轮次外壳。
   * @returns {Promise<object|null>} 当前页面里的轮次，或者无法确认目标时返回 null。 */
  async function locateHistoryRound(session, entries, key, withAnswer = false) {
    const {root} = session;
    if (!session.valid()) return null;
    const matches = row => row.key === key && (!withAnswer || row.answer);
    const initial = session.read()?.rounds.find(matches);
    if (initial) return initial;
    const positions = new Map(entries.map((row, index) => [row.key, index]));
    const target = positions.get(key);
    if (target === undefined) return null;
    const deadline = performance.now() + locateTimeout;
    let top = entries[target].top - root.clientHeight / 4;
    while (session.valid() && performance.now() < deadline) {
      const snapshot = await moveToWindow(session, top, deadline);
      if (!snapshot) return null;
      const found = snapshot.rounds.find(matches);
      if (found) return found;
      const indices = snapshot.rounds.map(row => positions.get(row.key));
      if (indices.some((index, i) => index === undefined || (i && index !== indices[i - 1] + 1))) return null;
      const currentTop = root.scrollTop;
      const halfView = Math.max(1, root.clientHeight / 2);
      // 未测量的轮次会让 ChatGPT 动态修正总高度，跨页远跳可能被拉回。
      // 按实际挂载轮次的顺序调整方向，用最后一次测得的行边界逐步逼近。
      if (indices.at(-1) < target) {
        if (snapshot.atEnd) return null;
        top = Math.min(maximum(root), Math.max(currentTop + halfView, snapshot.rounds.at(-1).bottom - halfView));
      } else if (indices[0] > target) {
        if (snapshot.atStart) return null;
        top = Math.max(0, Math.min(currentTop - halfView, snapshot.rounds[0].top - halfView));
      } else {
        // 外壳已经出现，允许站点补挂载这个位置上的回答。
        await delay();
        top = currentTop;
      }
    }
    return null;
  }

  Object.assign(api, {createRoundHistory, scanRoundHistory, locateHistoryRound, waitForHistoryWindow});
})();
