import type { ReactNode } from 'react';
import { Switch } from '../common/Switch';

interface SettingsGroupProps {
  title: string;
  desc?: string;
  children: ReactNode;
}

/** 设置分组：标题与说明在卡片上方，卡片内放设置行（Covibe Hub 设置页风格）。 */
export function SettingsGroup({ title, desc, children }: SettingsGroupProps) {
  return (
    <section className="notos-settings-group">
      <div className="notos-settings-group-head">
        <h2 className="notos-settings-group-title">{title}</h2>
        {desc ? <p className="notos-settings-group-desc">{desc}</p> : null}
      </div>
      {children}
    </section>
  );
}

interface SettingsCardProps {
  children: ReactNode;
  className?: string;
}

export function SettingsCard({ children, className = '' }: SettingsCardProps) {
  return <div className={('notos-settings-card ' + className).trim()}>{children}</div>;
}

interface SettingsRowProps {
  title?: ReactNode;
  desc?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
}

export function SettingsRow({ title, desc, children, stack = false }: SettingsRowProps) {
  return (
    <div className={'notos-settings-row' + (stack ? ' is-stack' : '')}>
      {title !== undefined ? (
        <div className="notos-settings-label">
          <span>{title}</span>
          {desc ? <small>{desc}</small> : null}
        </div>
      ) : null}
      {children !== undefined && children !== null ? (
        <div className="notos-settings-control">{children}</div>
      ) : null}
    </div>
  );
}

interface SettingsToggleRowProps {
  title: string;
  desc?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
}

export function SettingsToggleRow({ title, desc, checked, onChange, ariaLabel, disabled }: SettingsToggleRowProps) {
  return (
    <div className="notos-settings-row is-toggle">
      <div className="notos-settings-label">
        <span>{title}</span>
        {desc ? <small>{desc}</small> : null}
      </div>
      <Switch
        checked={checked}
        onChange={onChange}
        ariaLabel={ariaLabel ?? title}
        disabled={disabled}
        title={title}
      />
    </div>
  );
}
