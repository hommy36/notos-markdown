import { lazy, Suspense } from 'react';

const AiPanel = lazy(() =>
  import('../ai/AiPanel').then((mod) => ({ default: mod.AiPanel })),
);

/** 分屏树里的 AI 窗格：外壳与文档窗格一致，内部由 AI 面板自己的标题栏承担头部。 */
export function AiPane() {
  return (
    <div className="notos-pane is-ai">
      <Suspense fallback={null}>
        <AiPanel />
      </Suspense>
    </div>
  );
}
