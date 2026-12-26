/**
 * Vbeta 设置页「描述补齐 + 页头说明」。
 *
 * 老师要求「对设置每个项都要添加描述并且检查是否可用」。设置行分散在 11 个分组组件里，
 * 有的用通用控件（`controls.tsx`），有的完全是手写 JSX。逐个组件手抄说明必然漏、必然漂移，
 * 所以描述统一放在 `registry.ts`，这里负责两件事：
 *
 * 1. **页头**：显示当前分组的 `summary`（这页管什么、什么时候来）与本页设置项数量；
 * 2. **补齐**：扫描设置内容区里所有「一行一个设置」的容器，若这行还没有说明文字，
 *    按可见 label 从 registry 反查并插入 `.set-desc`。通用控件已经在 `controls.tsx`
 *    里自动补过一次，这里跳过已有 `.set-desc` 的行，不会重复。
 *
 * 为什么用 MutationObserver 而不是 `useEffect([group])`：分组内部还有条件渲染
 * （展开高级设置、点开某个折叠、状态变化后多出一行），这些只改子树、不改 group。
 * 回调里先 disconnect 再写 DOM 再 observe，避免自身插入触发无限递归。
 */
import { useEffect, useRef, type RefObject } from 'react';
import { settingByLabel, settingsOfGroup, uniqueSettingIdByLabel } from './registry';
import { NAV_SECTIONS, type Group } from './types';

/** 一行一个设置的容器。只认叶子行：里面又套了一行的容器跳过，避免把说明插到整块卡片上 */
const ROW_SELECTOR = '.set-toggle, .set-field, .set-row, .set-field-stack';
const CHILD_ROW_SELECTOR = '.set-toggle, .set-field, .set-row, .set-field-stack';

function summaryOf(group: Group): { title: string; summary: string; count: number } | null {
  for (const sec of NAV_SECTIONS) {
    const found = sec.items.find((it) => it.key === group);
    if (found) {
      return {
        title: found.label,
        summary: found.summary ?? '',
        count: settingsOfGroup(group).length,
      };
    }
  }
  return null;
}

/**
 * 扫一遍内容区，给缺说明的行补说明。
 * 返回本次实际补了几行（供调试与测试观察，不参与渲染）。
 */
export function fillSettingDescriptions(root: HTMLElement): number {
  let filled = 0;
  const rows = Array.from(root.querySelectorAll<HTMLElement>(ROW_SELECTOR));
  for (const row of rows) {
    // 容器里还套着设置行 → 这是卡片/分区，不是一行，跳过
    if (row.querySelector(CHILD_ROW_SELECTOR)) continue;
    // 已经有说明（通用控件补的、或组件手写的具体文案）→ 不覆盖
    if (row.querySelector('.set-desc, .set-desc-auto')) continue;

    const labelEl = row.querySelector<HTMLElement>('.set-label');
    if (!labelEl) continue;
    const label = (labelEl.textContent ?? '').replace(/（[^）]*）\s*$/, '').trim();
    if (!label) continue;
    const item = settingByLabel(label);
    if (!item) continue;

    const desc = document.createElement('div');
    desc.className = 'set-desc set-desc-auto';
    desc.setAttribute('data-auto-desc-for', item.id);
    desc.textContent = item.description;
    row.appendChild(desc);
    row.classList.add('set-has-auto-desc');

    // 顺手补上稳定 id：旧组件里很多行没有 data-setting-id，审计只能靠 label 子串蒙
    if (!row.getAttribute('data-setting-id')) {
      const id = uniqueSettingIdByLabel(label);
      if (id) row.setAttribute('data-setting-id', id);
    }
    filled += 1;
  }
  return filled;
}

/**
 * 挂到设置内容区：首次扫描 + 子树变化后重扫。
 *
 * 从页头元素的 ref 用 `closest()` 往上找内容区，而不是 `document.querySelector`：
 * 后者在离屏渲染（DOM 测试、预渲染）里根本找不到节点，描述就静默不补了。
 */
export function useSettingDescriptions(group: Group, anchorRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const anchor = anchorRef.current;
    const root = (anchor?.closest<HTMLElement>('.settings-content') ??
      document.querySelector<HTMLElement>('.settings-content'));
    if (!root || typeof MutationObserver === 'undefined') return undefined;

    let observer: MutationObserver | null = null;
    const scan = (): void => {
      observer?.disconnect();
      try {
        fillSettingDescriptions(root);
      } finally {
        observer?.observe(root, { childList: true, subtree: true });
      }
    };

    observer = new MutationObserver(() => scan());
    fillSettingDescriptions(root);
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer?.disconnect();
      observer = null;
    };
  }, [group, anchorRef]);
}

/** 分组页头：标题 + 一句话说明 + 本页项数；同时承担本页描述补齐的挂载点 */
export function GroupIntro({ group }: { group: Group }): JSX.Element | null {
  const ref = useRef<HTMLElement>(null);
  useSettingDescriptions(group, ref);
  const info = summaryOf(group);
  if (!info) return null;
  return (
    <header ref={ref} className="settings-group-intro" data-group={group}>
      <div className="settings-group-intro-top">
        <h2 className="settings-group-intro-title">{info.title}</h2>
        <span className="settings-group-intro-count">{info.count} 项设置</span>
      </div>
      {info.summary && <p className="settings-group-intro-summary">{info.summary}</p>}
      <p className="settings-group-intro-tip">每一项下面的灰色小字说明了它管什么、默认怎样、有什么代价；顶部搜索也能搜这些说明。</p>
    </header>
  );
}
