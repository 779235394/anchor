import type { CSSProperties } from 'react';
import type { PoeticThemePreset } from '@/domain/poeticThemes';

interface PoeticThemeThumbnailProps {
  preset: PoeticThemePreset;
  /** 卡片高度，默认 64px（设置画廊），导出弹窗横向条可传 compact */
  compact?: boolean;
}

/**
 * 渲染单套古典诗境的微缩纸面结构示意：
 * 直观体现画布底色、纸张底色、标题装饰（深蓝横幅 / 居中短横线 / 双底线 / 上下书栏线）与引用竖标。
 */
export function PoeticThemeThumbnail({ preset, compact = false }: PoeticThemeThumbnailProps) {
  const { thumb, typography } = preset;
  const isBanner = typography.h1Variant === 'banner';
  const isDoubleRule = typography.h1Variant === 'double-rule';
  const isClassicFrame = typography.h1Variant === 'classic-frame';
  const hasCenterShort = Boolean(thumb.h1CenterShort && thumb.h1CenterShort !== 'transparent');
  const isCenteredTitle =
    typography.h1Variant === 'centered-short-bar' ||
    typography.h1Variant === 'centered-plain' ||
    isClassicFrame;

  // 计算顶部标题区的装饰边框与内边距（避免嵌套三元表达式）
  const headerStyle: CSSProperties = {
    alignItems: isCenteredTitle ? 'center' : 'flex-start',
    background: isBanner ? thumb.h1Bg : 'transparent',
    paddingBottom: '1px',
  };
  if (isBanner) {
    headerStyle.borderRadius = '3px';
    headerStyle.padding = '2px 4px';
  } else if (isDoubleRule) {
    headerStyle.borderBottom = `2.5px double ${preset.accent}`;
    headerStyle.paddingBottom = '2px';
  } else if (isClassicFrame) {
    headerStyle.borderTop = '1px solid #C5B397';
    headerStyle.borderBottom = '1px solid #C5B397';
    headerStyle.paddingTop = '1px';
    headerStyle.paddingBottom = '2px';
    headerStyle.width = '100%';
  } else if (!hasCenterShort && thumb.h1Bar !== 'none') {
    headerStyle.borderBottom = thumb.h1Bar;
  }

  let titleBarWidth = '58%';
  if (isBanner) {
    titleBarWidth = '56%';
  } else if (isCenteredTitle) {
    titleBarWidth = '46%';
  }

  return (
    <div
      className={
        compact
          ? 'w-full h-[46px] rounded-[7px] p-1.5 flex flex-col justify-between overflow-hidden relative'
          : 'w-full h-[64px] rounded-[9px] p-2 flex flex-col justify-between overflow-hidden relative'
      }
      style={{
        background: preset.canvasBg,
        border: '1px solid var(--hairline-soft)',
      }}
    >
      {/* 模拟内部纸面卡片 */}
      <div
        className={
          compact
            ? 'w-full h-full rounded-[5px] px-1.5 py-1 flex flex-col justify-between overflow-hidden'
            : 'w-full h-full rounded-[6px] px-2 py-1.5 flex flex-col justify-between overflow-hidden'
        }
        style={{
          background: thumb.bg,
          border:
            preset.id === 'pure-print'
              ? '1px solid #CFCFCF'
              : '0.5px solid rgba(128, 128, 128, 0.16)',
        }}
      >
        {/* 顶部标题结构特征 */}
        <div className="flex flex-col" style={headerStyle}>
          <span
            className="block rounded-full"
            style={{
              width: titleBarWidth,
              height: compact ? '3px' : '4px',
              background: thumb.h1Text,
              opacity: isBanner ? 0.94 : 0.85,
            }}
          />
          {hasCenterShort && (
            <span
              className="block rounded-full mt-[2px]"
              style={{
                width: compact ? '14px' : '18px',
                height: '2px',
                background: thumb.h1CenterShort,
              }}
            />
          )}
        </div>

        {/* 中部微缩正文行 */}
        <div className="space-y-[2px] my-[1.5px]">
          <span
            className="block rounded-full"
            style={{ width: '88%', height: '2px', background: thumb.text, opacity: 0.42 }}
          />
          {!compact && (
            <span
              className="block rounded-full"
              style={{ width: '68%', height: '2px', background: thumb.text, opacity: 0.3 }}
            />
          )}
        </div>

        {/* 底部引用块与主色竖标 */}
        <div
          className={
            compact
              ? 'w-full h-[7px] rounded-[2px] flex items-center px-1'
              : 'w-full h-[10px] rounded-[2.5px] flex items-center px-1.5'
          }
          style={{
            background: thumb.quoteBg,
            borderLeft: `2.5px solid ${thumb.quoteBar}`,
          }}
        >
          <span
            className="block rounded-full"
            style={{ width: '54%', height: '2px', background: thumb.text, opacity: 0.45 }}
          />
        </div>
      </div>
    </div>
  );
}
