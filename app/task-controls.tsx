import {ChevronDown} from 'lucide-react';
import type {ReactNode} from 'react';

export function Fold({title, hint, children, panel = false}: {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
  panel?: boolean;
}) {
  return <details className={panel ? 'task-fold panel' : 'task-fold'}>
    <summary>
      <span>{title}</span>
      {hint && <small>{hint}</small>}
      <ChevronDown size={16} aria-hidden="true"/>
    </summary>
    <div className="task-fold-body">{children}</div>
  </details>;
}

export function TaskSwitch<T extends string>({label, value, options, onChange}: {
  label: string;
  value: T;
  options: readonly {id: T; title: string}[];
  onChange: (value: T) => void;
}) {
  return <div className="task-switch" role="group" aria-label={label}>
    {options.map(option => <button key={option.id} type="button"
      aria-pressed={value === option.id} onClick={() => onChange(option.id)}>
      {option.title}
    </button>)}
  </div>;
}
