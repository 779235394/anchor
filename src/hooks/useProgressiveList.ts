import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

interface ProgressiveListOptions {
  /** 首屏默认渲染条数（默认 60） */
  initialSize?: number;
  /** 每次触底追加条数（默认 60） */
  step?: number;
  /** 筛选或视图切换时自动重置已展开数量的键 */
  resetKey?: string;
  /** 调用方实际已展示的保底条数（用于多分组保底超首屏配额时确保触底步进始终净增长） */
  minAdvanceBase?: number;
}

interface ProgressiveListResult<T> {
  visibleItems: T[];
  hasMore: boolean;
  expandedAll: boolean;
  totalCount: number;
  visibleCount: number;
  showAll: () => void;
  sentinelRef: (node: HTMLDivElement | null) => void;
}

/**
 * 零依赖长列表渐进分批加载 Hook：首屏渲染前 `initialSize` 条，配合 `IntersectionObserver`
 * 在滚动接近底部时自动追加下一批，并提供持久一键展开全部能力，完整保留分组、拖放与可变高度布局。
 */
export function useProgressiveList<T>(
  items: readonly T[],
  options: ProgressiveListOptions = {},
): ProgressiveListResult<T> {
  const { initialSize = 60, step = 60, resetKey = '', minAdvanceBase = 0 } = options;
  const [state, setState] = useState<{ key: string; limit: number; expandedAll: boolean }>({
    key: resetKey,
    limit: initialSize,
    expandedAll: false,
  });
  const observerRef = useRef<IntersectionObserver | null>(null);
  const sentinelNodeRef = useRef<HTMLDivElement | null>(null);
  const minAdvanceBaseRef = useRef(minAdvanceBase);
  minAdvanceBaseRef.current = minAdvanceBase;

  // 筛选键变更时同步提交复位状态，既保证首帧零闪烁，又杜绝 A -> B -> A 切回时残留旧展开态
  if (state.key !== resetKey) {
    setState({ key: resetKey, limit: initialSize, expandedAll: false });
  }

  const isSameKey = state.key === resetKey;
  const activeExpandedAll = isSameKey ? state.expandedAll : false;
  const activeLimit = isSameKey ? state.limit : initialSize;

  const totalCount = items.length;
  const effectiveLimit = activeExpandedAll ? totalCount : Math.min(activeLimit, totalCount);
  const hasMore = !activeExpandedAll && effectiveLimit < totalCount;

  /** 标记当前列表为已全部展开，后续新增条目不再重新触发截断 */
  const showAll = useCallback(() => {
    setState({ key: resetKey, limit: totalCount, expandedAll: true });
  }, [resetKey, totalCount]);

  /** 绑定或清理底部哨兵节点的可见性监听器，在触底前自动追加下一批渲染配额 */
  const setupObserver = useCallback(
    (node: HTMLDivElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      sentinelNodeRef.current = node;
      if (!node || !hasMore || typeof IntersectionObserver === 'undefined') {
        return;
      }
      const obs = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setState((prev) => {
              const prevLimit = prev.key === resetKey ? prev.limit : initialSize;
              const effectiveBase = Math.max(prevLimit, minAdvanceBaseRef.current);
              const nextLimit = Math.min(totalCount, effectiveBase + step);
              return {
                key: resetKey,
                limit: nextLimit,
                expandedAll: prev.key === resetKey ? prev.expandedAll : false,
              };
            });
          }
        },
        { rootMargin: '240px 0px' },
      );
      obs.observe(node);
      observerRef.current = obs;
    },
    [effectiveLimit, hasMore, initialSize, resetKey, step, totalCount],
  );

  useEffect(() => {
    setupObserver(sentinelNodeRef.current);
    return () => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
    };
  }, [setupObserver]);

  const visibleItems = useMemo(
    () => (hasMore ? items.slice(0, effectiveLimit) : (items as T[])),
    [items, hasMore, effectiveLimit],
  );

  return {
    visibleItems,
    hasMore,
    expandedAll: activeExpandedAll,
    totalCount,
    visibleCount: visibleItems.length,
    showAll,
    sentinelRef: setupObserver,
  };
}
