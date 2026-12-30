import type { ViewMode } from '../../stores/documentsStore';
import { Segmented, type SegmentedOption } from '../common/Segmented';

const MODES: SegmentedOption<ViewMode>[] = [
  { id: 'edit', label: '编辑', title: '所见即所得' },
  { id: 'source', label: '源码', title: 'Ctrl+/' },
  { id: 'read', label: '阅读', title: 'Ctrl+E' },
];

export function ViewModeSwitch({
  value,
  onChange,
  disabled,
}: {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  disabled?: boolean;
}) {
  return (
    <Segmented
      ariaLabel="视图模式"
      value={value}
      options={MODES.map((mode) => ({ ...mode, disabled }))}
      onChange={onChange}
    />
  );
}
