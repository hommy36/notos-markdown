import { useState } from 'react';
import { HelpCircle } from 'lucide-react';
import type { FormFieldDef, FormRequest } from '../../types/ai';
import { Button } from '../common/Button';
import { Select } from '../common/Select';

type FieldControl = 'select' | 'multiselect' | 'boolean' | 'text';

function controlOf(field: FormFieldDef): FieldControl {
  const kind = (field.kind || '').toLowerCase();
  const options = Array.isArray(field.options) ? field.options : [];
  if (options.length > 0) {
    const multi = field.multiple || kind.includes('multi') || kind.includes('array');
    return multi ? 'multiselect' : 'select';
  }
  if (kind.includes('bool')) return 'boolean';
  return 'text';
}

function initialValues(form: FormRequest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of form.fields) {
    const control = controlOf(field);
    if (control === 'multiselect') out[field.name] = [];
    else if (control === 'boolean') out[field.name] = false;
    else out[field.name] = '';
  }
  return out;
}

function fieldAnswered(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'boolean') return true;
  if (typeof value === 'string') return value.trim() !== '';
  return value !== undefined && value !== null;
}

export function FormCard({
  form,
  onSubmit,
  onSkip,
}: {
  form: FormRequest;
  onSubmit: (answer: Record<string, unknown>) => void;
  onSkip: () => void;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(() => initialValues(form));
  const setValue = (name: string, value: unknown) => {
    setValues((prev) => ({ ...prev, [name]: value }));
  };
  const toggleMulti = (name: string, option: string) => {
    const current = Array.isArray(values[name]) ? (values[name] as string[]) : [];
    const next = current.includes(option)
      ? current.filter((item) => item !== option)
      : [...current, option];
    setValue(name, next);
  };
  const missing = form.fields.filter(
    (field) => field.required && !fieldAnswered(values[field.name]),
  );

  const submit = () => {
    if (missing.length > 0) return;
    const answer: Record<string, unknown> = {};
    for (const field of form.fields) {
      const value = values[field.name];
      if (!fieldAnswered(value)) continue;
      if (typeof value === 'string') answer[field.name] = value.trim();
      else answer[field.name] = value;
    }
    onSubmit(answer);
  };

  return (
    <div className="notos-ai-card is-form">
      <div className="notos-ai-card-head">
        <HelpCircle size={14} />
        <span>{form.title || '需要你的确认'}</span>
      </div>
      <div className="notos-ai-form-fields">
        {form.fields.map((field) => {
          const control = controlOf(field);
          const value = values[field.name];
          const options = Array.isArray(field.options) ? field.options : [];
          return (
            <div key={field.name} className="notos-ai-form-field">
              <div className="notos-ai-form-label">
                <span>{field.label || field.name}</span>
                {field.required ? <span className="notos-ai-required">*</span> : null}
              </div>
              {field.description ? (
                <div className="notos-ai-form-desc">{field.description}</div>
              ) : null}
              {control === 'select' && options.length > 5 ? (
                <Select
                  className="notos-select notos-ai-form-select"
                  ariaLabel={field.label || field.name}
                  value={typeof value === 'string' ? value : ''}
                  placeholder="请选择…"
                  menuMinWidth={0}
                  menuMaxWidth={280}
                  options={[
                    { value: '', label: '请选择…' },
                    ...options.map((opt) => ({ value: opt, label: opt })),
                  ]}
                  onChange={(next) => setValue(field.name, next)}
                />
              ) : control === 'select' ? (
                <div className="notos-ai-pills">
                  {options.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      className={'notos-ai-pill' + (value === opt ? ' is-active' : '')}
                      onClick={() => setValue(field.name, value === opt ? '' : opt)}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              ) : control === 'multiselect' ? (
                <div className="notos-ai-pills">
                  {options.map((opt) => {
                    const selected = Array.isArray(value) && (value as string[]).includes(opt);
                    return (
                      <button
                        key={opt}
                        type="button"
                        className={'notos-ai-pill' + (selected ? ' is-active' : '')}
                        onClick={() => toggleMulti(field.name, opt)}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              ) : control === 'boolean' ? (
                <div className="notos-ai-pills">
                  <button
                    type="button"
                    className={'notos-ai-pill' + (value === true ? ' is-active' : '')}
                    onClick={() => setValue(field.name, true)}
                  >
                    是
                  </button>
                  <button
                    type="button"
                    className={'notos-ai-pill' + (value === false ? ' is-active' : '')}
                    onClick={() => setValue(field.name, false)}
                  >
                    否
                  </button>
                </div>
              ) : (
                <textarea
                  className="notos-ai-form-input"
                  rows={2}
                  value={typeof value === 'string' ? value : ''}
                  placeholder="输入回答…"
                  onChange={(event) => setValue(field.name, event.target.value)}
                />
              )}
            </div>
          );
        })}
      </div>
      <div className="notos-ai-card-actions">
        <Button variant="primary" disabled={missing.length > 0} onClick={submit}>
          提交
        </Button>
        <Button variant="ghost" onClick={onSkip}>
          跳过
        </Button>
      </div>
    </div>
  );
}
