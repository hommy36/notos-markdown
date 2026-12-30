interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
  title?: string;
}

/** 开关：Covibe Hub 风格 40×22 胶囊，role=switch。 */
export function Switch({ checked, onChange, ariaLabel, disabled, title }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
      className={'notos-switch' + (checked ? ' is-on' : '')}
      onClick={() => onChange(!checked)}
    >
      <span className="notos-switch-thumb" aria-hidden="true" />
    </button>
  );
}
