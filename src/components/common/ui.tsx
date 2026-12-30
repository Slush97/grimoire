import { Children, Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Archive, Check, Loader2, X, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import Tx from '../translation/Tx';
import { ContentFilterContext, useContentFilter } from './contentFilter';

interface CardProps {
    id?: string;
    children?: ReactNode;
    className?: string;
    contentClassName?: string;
    title?: ReactNode;
    icon?: LucideIcon;
    // Stands in for the icon when the slot has to be a control, such as a drag handle.
    leading?: ReactNode;
    description?: ReactNode;
    action?: ReactNode;
    // Controls the left accent bar. 'subtle' is the default HUD callout look;
    // 'active' makes the bar thicker and full-opacity so it can stand in for a
    // ring/border highlight; 'none' suppresses it entirely.
    accentEdge?: 'none' | 'subtle' | 'active';
}

export function Card({ id, children, className = '', contentClassName = '', title, icon: Icon, leading, description, action, accentEdge }: CardProps) {
    const { visible, childrenFilter } = useContentFilter(id);
    if (!visible) return null;
    const showHeader = !!(title || action);
    const edge: NonNullable<CardProps['accentEdge']> = accentEdge ?? (showHeader ? 'subtle' : 'none');
    const edgeClass = edge === 'active' ? 'w-[3px] bg-accent' : 'w-[2px] bg-accent/60';
    const hasBody = children !== undefined && children !== null && children !== false;
    const hasCustomPadding = /\bp(?:[xytrbl])?-/.test(contentClassName);
    const bodyClassName = `${hasCustomPadding ? '' : 'p-5 '}${contentClassName}`.trim();
    return (
        <ContentFilterContext value={childrenFilter}>
            <div id={id} className={`bg-bg-secondary/50 backdrop-blur-sm border border-hl/5 rounded-sm overflow-hidden relative ${className}`}>
                {edge !== 'none' && <span aria-hidden className={`absolute left-0 top-0 bottom-0 ${edgeClass}`} />}
                {showHeader && (
                    <div className={`px-5 py-4 flex flex-wrap items-center justify-between gap-4 ${hasBody ? 'border-b border-hl/5' : ''}`}>
                        <div className="min-w-0">
                            {title && (
                                <div className={`flex items-center gap-2 ${description ? 'mb-1' : ''}`}>
                                    {leading ?? (Icon && <Icon className="w-4 h-4 text-accent" />)}
                                    <h3 className="text-lg font-semibold text-text-primary tracking-wide font-reaver">{title}</h3>
                                </div>
                            )}
                            {description && (
                                <p className="text-xs text-text-secondary">{description}</p>
                            )}
                        </div>
                        {action && <div className="shrink-0">{action}</div>}
                    </div>
                )}
                {hasBody && <div className={bodyClassName}>{children}</div>}
            </div>
        </ContentFilterContext>
    );
}

interface BadgeProps {
    children: ReactNode;
    variant?: 'success' | 'warning' | 'error' | 'info' | 'neutral';
    className?: string;
}

export function Badge({ children, variant = 'neutral', className = '' }: BadgeProps) {
    const variants = {
        success: 'bg-state-success/10 text-state-success border-state-success/20',
        warning: 'bg-state-warning/10 text-state-warning border-state-warning/20',
        error: 'bg-state-danger/10 text-state-danger border-state-danger/20',
        info: 'bg-state-info/10 text-state-info border-state-info/20',
        neutral: 'bg-hl/5 text-text-secondary border-hl/10',
    };

    return (
        <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-sm text-xs font-medium border ${variants[variant]} ${className}`}>
            {children}
        </span>
    );
}

// ============================================================================
// Tag - Game-HUD styled status marker for cards (Load #, Conflict, Update,
// Installed, Outdated, NSFW, Sound, etc). Uses a sharp 3px radius with a
// bright leading accent bar so tags read as decisive callouts rather than
// soft web-style pills.
// ============================================================================

type TagTone = 'accent' | 'update' | 'warning' | 'danger' | 'success' | 'accepted' | 'info' | 'neutral';

interface TagProps {
    children: ReactNode;
    tone?: TagTone;
    /**
     * `overlay` sits on top of imagery/thumbnails. Fully opaque saturated
     *             background so it reads over any underlying art.
     * `inline` sits inside a card against its own surface. Uses a muted
     *             tinted bg with the tone's color as text.
     */
    variant?: 'overlay' | 'inline';
    icon?: LucideIcon;
    title?: string;
    className?: string;
}

export function Tag({
    children,
    tone = 'neutral',
    variant = 'inline',
    icon: Icon,
    title,
    className = '',
}: TagProps) {
    const tones: Record<TagTone, { text: string; border: string; fill: string; overlayBorder: string }> = {
        accent:  { text: 'text-accent',          border: 'border-accent/40',         fill: 'bg-accent/10',          overlayBorder: 'border-accent/70' },
        update:  { text: 'text-state-update',    border: 'border-state-update/40',   fill: 'bg-state-update/10',    overlayBorder: 'border-state-update/70' },
        warning: { text: 'text-state-warning',   border: 'border-state-warning/40',  fill: 'bg-state-warning/10',   overlayBorder: 'border-state-warning/70' },
        danger:  { text: 'text-state-danger',    border: 'border-state-danger/40',   fill: 'bg-state-danger/10',    overlayBorder: 'border-state-danger/70' },
        success: { text: 'text-state-success',   border: 'border-state-success/40',  fill: 'bg-state-success/10',   overlayBorder: 'border-state-success/70' },
        accepted: { text: 'text-state-accepted', border: 'border-state-accepted/40', fill: 'bg-state-accepted/10', overlayBorder: 'border-state-accepted/70' },
        info:    { text: 'text-state-info',      border: 'border-state-info/40',     fill: 'bg-state-info/10',      overlayBorder: 'border-state-info/70' },
        neutral: { text: 'text-text-secondary',  border: 'border-hl/10',          fill: 'bg-hl/5',            overlayBorder: 'border-hl/20' },
    };
    const t = tones[tone];
    const isOverlay = variant === 'overlay';
    const surface = isOverlay
        ? `always-dark bg-bg-primary/90 border ${t.overlayBorder} ${t.text} shadow-[0_1px_2px_rgba(0,0,0,0.35)]`
        : `${t.fill} border ${t.border} ${t.text} opacity-90`;
    return (
        <span
            title={title}
            className={`inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-semibold leading-none ${surface} ${className}`}
        >
            {Icon && <Icon className="w-3 h-3" />}
            {children}
        </span>
    );
}

export function ArchivedTag({ className = '' }: { className?: string }) {
    return (
        <Tag icon={Archive} className={`flex-shrink-0 uppercase tracking-wide ${className}`}>
            <Tx k="common.status.archived" fallback="Archived" />
        </Tag>
    );
}

export function CheckboxMark({
    checked,
    indeterminate = false,
    disabled = false,
    className = '',
    tone = 'accent',
    icon: Icon = Check,
    variant = 'default',
}: {
    checked: boolean;
    indeterminate?: boolean;
    disabled?: boolean;
    className?: string;
    tone?: 'accent' | 'success' | 'danger' | 'white';
    icon?: LucideIcon;
    variant?: 'default' | 'menu';
}) {
    const active = checked || indeterminate;
    const selectedStyles = tone === 'success' ? 'border-state-success bg-state-success'
        : tone === 'danger' ? 'border-state-danger bg-state-danger'
        : tone === 'white' ? 'border-white bg-white' : 'border-accent bg-accent';
    return (
        <span
            aria-hidden
            className={`flex-shrink-0 w-4 h-4 rounded-sm ${variant === 'menu' ? 'border' : 'border-2'} flex items-center justify-center transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-accent ${
                active ? selectedStyles : variant === 'menu' ? 'border-border' : 'border-border bg-bg-secondary'
            } ${disabled ? 'opacity-50' : ''} ${className}`}
        >
            {checked ? (
                <Icon className={`${variant === 'menu' ? 'w-3 h-3' : 'w-2.5 h-2.5'} ${variant === 'menu' && tone === 'accent' ? 'text-accent-foreground' : 'text-black'}`} strokeWidth={variant === 'menu' ? 2 : 3} />
            ) : indeterminate ? (
                <span className="w-2 h-0.5 rounded-full bg-black" />
            ) : null}
        </span>
    );
}

interface SliderProps {
    value: number;
    min: number;
    max: number;
    step?: number;
    onChange: (value: number) => void;
    label?: ReactNode;
    showValue?: boolean;
    className?: string;
    formatValue?: (val: number) => string;
    /** Render the value badge as a typed number input (commit on blur/Enter,
     *  clamped to min/max) for exact entry alongside the slider. */
    editable?: boolean;
}

function SliderValueInput({ value, min, max, step, onChange }: {
    value: number;
    min: number;
    max: number;
    step: number;
    onChange: (value: number) => void;
}) {
    const [text, setText] = useState(String(value));
    useEffect(() => { setText(String(value)); }, [value]);

    const commit = () => {
        const n = parseFloat(text);
        if (Number.isFinite(n)) {
            const clamped = Math.min(max, Math.max(min, n));
            onChange(clamped);
            setText(String(clamped));
        } else {
            setText(String(value));
        }
    };

    return (
        <input
            type="number"
            value={text}
            min={min}
            max={max}
            step={step}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
                if (e.key === 'Enter') {
                    commit();
                    e.currentTarget.blur();
                }
            }}
            className="w-16 text-right text-xs font-mono text-text-primary bg-bg-tertiary px-1.5 py-0.5 rounded-sm border border-transparent focus:border-accent focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
        />
    );
}

export function Slider({
    value,
    min,
    max,
    step = 1,
    onChange,
    label,
    showValue = true,
    className = '',
    formatValue,
    editable = false
}: SliderProps) {
    // Clamp so out-of-range values (e.g. imported from external config) can't
    // push the thumb outside the track.
    const percentage = Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));

    return (
        <div className={`space-y-2 ${className}`}>
            <div className="flex justify-between items-center">
                {label && <label className="text-sm font-medium text-text-secondary">{label}</label>}
                {showValue && (editable ? (
                    <SliderValueInput value={value} min={min} max={max} step={step} onChange={onChange} />
                ) : (
                    <span className="text-xs font-mono text-text-primary bg-bg-tertiary px-1.5 py-0.5 rounded-sm">
                        {formatValue ? formatValue(value) : value}
                    </span>
                ))}
            </div>
            <div className="relative h-6 flex items-center group">
                <div className="absolute w-full h-1.5 bg-bg-tertiary rounded-full overflow-hidden">
                    <div
                        className="h-full bg-accent transition-all duration-100 ease-out"
                        style={{ width: `${percentage}%` }}
                    />
                </div>
                <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={value}
                    onChange={(e) => onChange(parseFloat(e.target.value))}
                    className="absolute w-full h-full opacity-0 cursor-pointer"
                />
                <div
                    className="absolute h-4 w-4 bg-white rounded-full shadow-lg border-2 border-accent pointer-events-none transition-all duration-100 ease-out group-hover:scale-110"
                    style={{ left: `calc(${percentage}% - 8px)` }}
                />
            </div>
        </div>
    );
}

interface ProgressBarProps {
    value: number;
    max: number;
    /** Accessible name; pass the visible progress text. */
    label?: string;
    /** Work with no measurable progress: a pulsing segment instead of a fill. */
    indeterminate?: boolean;
    className?: string;
}

export function ProgressBar({ value, max, label, indeterminate = false, className = '' }: ProgressBarProps) {
    const percentage = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
    return (
        <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={max}
            aria-valuenow={indeterminate ? undefined : value}
            aria-label={label}
            className={`h-1.5 w-full overflow-hidden rounded-sm bg-bg-tertiary ${className}`}
        >
            {indeterminate ? (
                <div className="h-full w-1/3 animate-pulse rounded-sm bg-accent/70" />
            ) : (
                <div
                    className="h-full rounded-sm bg-accent transition-[width] duration-200 ease-out"
                    style={{ width: `${percentage}%` }}
                />
            )}
        </div>
    );
}

interface ToggleProps {
    id?: string;
    'aria-label'?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    label?: ReactNode;
    description?: ReactNode;
    className?: string;
    disabled?: boolean;
}

interface ToggleIndicatorProps {
    checked: boolean;
    disabled?: boolean;
    className?: string;
}

export function ToggleIndicator({ checked, disabled, className = '' }: ToggleIndicatorProps) {
    return (
        <span
            aria-hidden
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-150 ease-out motion-reduce:transition-none ${
                checked
                    ? 'border-accent/55 bg-accent/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] ring-1 ring-accent/25 group-hover:border-accent/75 group-hover:bg-accent/20 group-hover/toggle:border-accent/75 group-hover/toggle:bg-accent/20'
                    : 'border-hl/15 bg-hl/[0.16] group-hover:border-hl/25 group-hover:bg-hl/[0.22] group-hover/toggle:border-hl/25 group-hover/toggle:bg-hl/[0.22]'
            } ${disabled ? 'opacity-60' : ''} ${className}`}
        >
            <span
                className={`absolute left-0.5 h-5 w-5 rounded-full bg-text-primary/85 shadow-[0_1px_2px_rgba(0,0,0,0.35)] ring-1 transition-transform duration-150 ease-out motion-reduce:transition-none ${
                    checked ? 'translate-x-5' : 'translate-x-0'
                } ${checked ? 'ring-accent/45' : 'ring-hl/35'}`}
            />
        </span>
    );
}

export function Toggle({ id, checked, onChange, label, description, className = '', disabled, 'aria-label': ariaLabel }: ToggleProps) {
    const { visible } = useContentFilter(id);
    const descriptionId = useId();
    if (!visible) return null;
    return (
        <label id={id} title={label ? undefined : ariaLabel}
            className={`flex items-start gap-3 group ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'} ${className}`}>
            <div className="relative shrink-0">
                <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={checked}
                    onChange={(e) => !disabled && onChange(e.target.checked)}
                    disabled={disabled}
                    role="switch"
                    aria-label={ariaLabel}
                    aria-describedby={ariaLabel && description ? descriptionId : undefined}
                    aria-checked={checked}
                />
                <ToggleIndicator
                    checked={checked}
                    disabled={disabled}
                    className="peer-focus-visible:ring-2 peer-focus-visible:ring-accent/70 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-bg-primary peer-disabled:cursor-not-allowed"
                />
            </div>
            {(label || description) && <div>
                {/* The first line matches the switch height and trims to cap height, so the letters sit on the switch's center. */}
                {label && <span className="flex min-h-6 items-center text-sm font-medium text-text-primary group-hover:text-text-primary transition-colors"><span className="text-trim-cap">{label}</span></span>}
                {description && <p id={descriptionId} className="text-xs text-text-secondary mt-0.5">{description}</p>}
            </div>}
        </label>
    );
}

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: 'primary' | 'secondary' | 'toolbar' | 'danger' | 'ghost' | 'success' | 'warning' | 'update';
    size?: 'sm' | 'md';
    icon?: LucideIcon;
    isLoading?: boolean;
}

export function Button({
    children,
    variant = 'primary',
    size = 'md',
    icon: Icon,
    isLoading,
    className = '',
    disabled,
    ...props
}: ButtonProps) {
    const baseStyles = 'inline-flex items-center justify-center gap-2 rounded-sm border font-medium whitespace-nowrap transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-bg-primary disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer';

    const variants = {
        primary: 'border-accent/40 bg-accent/10 hover:bg-accent/20 hover:border-accent/60 text-text-primary focus-visible:ring-accent',
        update: 'border-state-update/40 bg-state-update/10 hover:bg-state-update/20 hover:border-state-update/60 text-text-primary focus-visible:ring-state-update',
        secondary: 'border-hl/5 bg-bg-tertiary hover:bg-hl/10 text-text-primary focus-visible:ring-hl/60',
        toolbar: 'border-border bg-bg-secondary hover:bg-bg-tertiary text-text-primary focus-visible:ring-accent',
        danger: 'border-state-danger/30 bg-state-danger/10 hover:bg-state-danger/20 hover:border-state-danger/50 text-state-danger focus-visible:ring-state-danger',
        success: 'border-state-success/30 bg-state-success/10 hover:bg-state-success/20 hover:border-state-success/50 text-state-success focus-visible:ring-state-success',
        warning: 'border-state-warning/30 bg-state-warning/10 hover:bg-state-warning/20 hover:border-state-warning/50 text-state-warning focus-visible:ring-state-warning',
        ghost: 'border-transparent hover:bg-hl/5 text-text-secondary hover:text-text-primary focus-visible:ring-hl/40',
    };

    const sizes = {
        sm: 'h-7 px-3 text-xs',
        md: 'h-8 px-3.5 text-sm',
    };

    // A lone label goes in a cap-trimmed box so flex centering centers the
    // letters (Radiance sits high in its line box). A fragment counts as one
    // child but usually holds icon + label; wrapping it would stack the
    // block-level svg above the text, so fragments and multi-child content
    // stay raw and keep the flex gap.
    const isFragment = isValidElement(children) && children.type === Fragment;
    const content = Children.count(children) === 1 && !isFragment
        ? <span className="text-trim-cap">{children}</span>
        : children;

    return (
        <button
            className={`${baseStyles} ${variants[variant]} ${sizes[size]} ${className}`}
            disabled={disabled || isLoading}
            {...props}
        >
            {isLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            ) : Icon ? (
                <Icon className="h-4 w-4" aria-hidden />
            ) : null}
            {content}
        </button>
    );
}

// ============================================================================
// IconButton - square icon-only button (modal close X, inline actions). One
// shape / size / focus treatment so every icon button across dialogs matches,
// instead of each surface hand-rolling its own. `label` is required (icon-only
// buttons need an accessible name) and doubles as the hover tooltip.
// ============================================================================

interface IconButtonProps extends Omit<React.ComponentPropsWithRef<'button'>, 'aria-label'> {
    icon: LucideIcon;
    /** Accessible name + hover tooltip (icon-only, so this is mandatory). */
    label: string;
    size?: 'sm' | 'md';
    tone?: 'default' | 'danger' | 'ghost';
    shape?: 'square' | 'round';
}

export function IconButton({ icon: Icon, label, size = 'md', tone = 'default', shape = 'square', className = '', children, ...props }: IconButtonProps) {
    const sizes = {
        sm: 'h-7 w-7',
        md: 'h-8 w-8',
    };
    const tones = {
        ghost: 'bg-transparent text-text-secondary hover:text-text-primary',
        default: 'border-border text-text-secondary hover:border-hl/25 hover:bg-hl/5 hover:text-text-primary',
        danger: 'border-border text-text-secondary hover:border-state-danger/60 hover:bg-state-danger/10 hover:text-state-danger',
    };
    const iconSize = size === 'sm' ? 'h-3.5 w-3.5' : 'h-4 w-4';
    return (
        <button
            type="button"
            aria-label={label}
            title={label}
            className={`flex flex-shrink-0 items-center justify-center ${shape === 'round' ? 'rounded-full' : 'rounded-sm'} ${tone === 'ghost' ? 'border-0' : 'border'} transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer ${sizes[size]} ${tones[tone]} ${className}`}
            {...props}
        >
            <Icon className={iconSize} aria-hidden />
            {children}
        </button>
    );
}

// ============================================================================
// ModalHeader - the pinned title row shared by dialogs: display-font title,
// optional subtitle, an optional actions slot (e.g. a Reset button), and a
// uniform close button. Replaces the divergent per-modal headers.
// ============================================================================

interface ModalHeaderProps {
    title: ReactNode;
    /** id wired to the Modal's labelledBy for aria-labelledby. */
    titleId?: string;
    subtitle?: ReactNode;
    /** Truncates the subtitle to one line with this as its tooltip (e.g. the
     *  full mod name). Without it the subtitle wraps. */
    subtitleTitle?: string;
    onClose: () => void;
    closeLabel?: string;
    closeDisabled?: boolean;
    /** Extra controls rendered left of the close button (e.g. a Reset action). */
    actions?: ReactNode;
    className?: string;
}

export function ModalHeader({
    title,
    titleId,
    subtitle,
    subtitleTitle,
    onClose,
    closeLabel,
    closeDisabled,
    actions,
    className = '',
}: ModalHeaderProps) {
    const { t } = useTranslation();
    return (
        <div className={`flex flex-shrink-0 items-start justify-between gap-3 px-5 pt-4 ${className}`}>
            <div className="min-w-0 pt-1">
                <h2 id={titleId} className="truncate font-reaver text-base font-semibold text-text-primary">
                    {title}
                </h2>
                {subtitle && (
                    <p className={`mt-0.5 text-xs text-text-secondary ${subtitleTitle ? 'truncate' : ''}`} title={subtitleTitle}>
                        {subtitle}
                    </p>
                )}
            </div>
            <div className="flex flex-shrink-0 items-center gap-2">
                {actions}
                <IconButton
                    icon={X}
                    label={closeLabel ?? t('common.actions.close')}
                    onClick={onClose}
                    disabled={closeDisabled}
                />
            </div>
        </div>
    );
}

// ============================================================================
// SegmentedControl - a single tab/segment language for "pick one option"
// rows (image-picker surfaces, appearance source kinds). role=tablist with
// roving arrow-key focus and aria-selected, so the two former divergent tab
// styles (underline vs pill) collapse to one.
// ============================================================================

/** Joined single-selection tabs for view options. */
export function ViewOptionControl<T extends string>({
    label,
    value,
    options,
    onChange,
    disabled = false,
}: {
    label: string;
    value: T;
    options: readonly { value: T; label: ReactNode; icon?: LucideIcon }[];
    onChange: (value: T) => void;
    disabled?: boolean;
}) {
    const refs = useRef<(HTMLButtonElement | null)[]>([]);

    const move = (from: number, dir: -1 | 1) => {
        if (disabled) return;
        const next = (from + dir + options.length) % options.length;
        onChange(options[next].value);
        refs.current[next]?.focus();
    };

    return (
        <div className="flex items-center rounded-lg border border-border bg-bg-secondary p-[3px]" role="tablist" aria-label={label}>
            {options.map((option, i) => {
                const Icon = option.icon;
                const active = option.value === value;
                return (
                    <button
                        key={option.value}
                        ref={(el) => { refs.current[i] = el; }}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        tabIndex={active ? 0 : -1}
                        disabled={disabled}
                        onClick={() => !disabled && onChange(option.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                                e.preventDefault();
                                move(i, 1);
                            } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                                e.preventDefault();
                                move(i, -1);
                            }
                        }}
                        className={`flex h-7 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default ${
                            active
                                ? 'bg-bg-tertiary text-text-primary'
                                : 'text-text-secondary hover:text-text-primary'
                        }`}
                    >
                        {Icon && <Icon className="h-3.5 w-3.5 flex-shrink-0" />}
                        <span className="min-w-0 translate-y-px truncate">{option.label}</span>
                    </button>
                );
            })}
        </div>
    );
}

interface SegmentOption<T extends string> {
    value: T;
    label: ReactNode;
    disabled?: boolean;
    /** Hover tooltip for the segment. */
    title?: string;
}

interface MultiSelectSegmentOption<T extends string> {
    value: T;
    label: ReactNode;
    ariaLabel?: string;
    icon?: LucideIcon;
    title?: string;
}

interface MultiSelectSegmentsProps<T extends string> {
    options: readonly MultiSelectSegmentOption<T>[];
    selected: readonly T[];
    onToggle: (value: T) => void;
    label: string;
    multiselectable?: boolean;
    tone?: 'accent' | 'neutral';
    /** Optional right-click shortcut. Selection rules stay with the caller. */
    onSelectOnly?: (value: T) => void;
    className?: string;
    itemClassName?: string;
}

/** Joined tabs with independent selection and focus, shared by Browse sections
 * and Installed filters. Callers decide whether an empty selection is valid. */
export function MultiSelectSegments<T extends string>({
    options,
    selected,
    onToggle,
    label,
    multiselectable = true,
    tone = 'accent',
    onSelectOnly,
    className = '',
    itemClassName = 'h-8 px-3',
}: MultiSelectSegmentsProps<T>) {
    const refs = useRef<(HTMLButtonElement | null)[]>([]);
    const [focused, setFocused] = useState<T>();
    const tabStop = options.find((option) => option.value === focused)
        ?? options.find((option) => selected.includes(option.value))
        ?? options[0];

    return (
        <div role="tablist" aria-label={label} aria-multiselectable={multiselectable}
            className={`flex items-center rounded-lg border border-border bg-bg-secondary p-[3px] ${className}`}>
            {options.map((option, index) => {
                const Icon = option.icon;
                const active = selected.includes(option.value);
                return <button
                    key={option.value}
                    ref={(node) => { refs.current[index] = node; }}
                    type="button"
                    role="tab"
                    aria-label={option.ariaLabel}
                    aria-selected={active}
                    tabIndex={option === tabStop ? 0 : -1}
                    title={option.title}
                    onFocus={() => setFocused(option.value)}
                    onClick={() => onToggle(option.value)}
                    onContextMenu={onSelectOnly ? (event) => {
                        event.preventDefault();
                        event.currentTarget.focus();
                        onSelectOnly(option.value);
                    } : undefined}
                    onKeyDown={(event) => {
                        let next: number;
                        switch (event.key) {
                            case 'ArrowRight': case 'ArrowDown': next = (index + 1) % options.length; break;
                            case 'ArrowLeft': case 'ArrowUp': next = (index - 1 + options.length) % options.length; break;
                            case 'Home': next = 0; break;
                            case 'End': next = options.length - 1; break;
                            default: return;
                        }
                        event.preventDefault();
                        refs.current[next]?.focus();
                    }}
                    className={`flex min-w-0 items-center justify-center gap-1.5 rounded-md transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${itemClassName} ${
                        active ? `${tone === 'neutral' ? 'bg-bg-tertiary' : 'bg-accent/15'} text-text-primary` : 'text-text-secondary hover:text-text-primary'
                    }`}
                >
                    {Icon && <Icon className="h-4 w-4 flex-shrink-0" aria-hidden />}
                    {option.label}
                </button>;
            })}
        </div>
    );
}

interface SegmentedControlProps<T extends string> {
    options: readonly SegmentOption<T>[];
    value: T;
    onChange: (value: T) => void;
    label?: string;
    className?: string;
    /** Equal-width segments that stretch to fill the container, instead of the
     *  default content-width chips. Use for full-width pickers (e.g. a settings
     *  popover row) where the segments should split the available width. */
    fill?: boolean;
    /** Disable the whole control (no clicks, no roving focus). The default variant
     *  leaves dimming to the caller so the control's label can dim alongside it;
     *  `joined` dims its own segments. */
    disabled?: boolean;
    variant?: 'default' | 'joined' | 'underline';
    framed?: boolean;
    size?: 'sm' | 'md';
    panelId?: string;
}

export function SegmentedControl<T extends string>({
    options, value, onChange, label, className = '', fill = false, disabled = false,
    variant = 'default', framed = true, size = 'md', panelId,
}: SegmentedControlProps<T>) {
    const refs = useRef<(HTMLButtonElement | null)[]>([]);
    const containerRef = useRef<HTMLDivElement>(null);
    const indicatorRef = useRef<HTMLDivElement>(null);
    const joined = variant === 'joined';
    const underline = variant === 'underline';
    const activeIndex = options.findIndex(option => option.value === value);
    const optionKey = options.map(option => option.value).join('|');

    useLayoutEffect(() => {
        if (!joined) return;
        const container = containerRef.current;
        const indicator = indicatorRef.current;
        if (!container || !indicator) return;
        const update = () => {
            const active = refs.current[activeIndex];
            if (!active) { indicator.style.opacity = '0'; return; }
            indicator.style.width = active.offsetWidth + 'px';
            indicator.style.height = active.offsetHeight + 'px';
            indicator.style.transform = 'translate(' + active.offsetLeft + 'px, ' + active.offsetTop + 'px)';
            indicator.style.opacity = '1';
        };
        if (!indicator.dataset.ready) indicator.style.transition = 'none';
        update();
        const frame = requestAnimationFrame(() => { indicator.style.transition = ''; indicator.dataset.ready = 'true'; });
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
        observer?.observe(container);
        window.addEventListener('resize', update);
        return () => { cancelAnimationFrame(frame); observer?.disconnect(); window.removeEventListener('resize', update); };
    }, [joined, optionKey, activeIndex]);

    const select = (index: number) => {
        if (disabled || options[index]?.disabled) return;
        onChange(options[index].value);
        refs.current[index]?.focus();
    };
    const move = (from: number, direction: -1 | 1) => {
        for (let step = 1; step <= options.length; step++) {
            const next = (from + direction * step + options.length) % options.length;
            if (!options[next].disabled) { select(next); return; }
        }
    };
    const container = underline ? 'flex w-full items-center gap-6 border-b border-border'
        : joined ? 'relative flex rounded-lg p-1 ' + (framed ? 'border border-border bg-bg-secondary/90' : '') + (fill ? ' w-full' : ' w-fit')
        : 'flex gap-1.5 ' + (fill ? 'w-full' : 'flex-wrap');
    const tabStyle = (active: boolean) => {
        const ink = active ? 'text-text-primary' : 'text-text-secondary hover:text-text-primary';
        if (underline) return 'relative py-2.5 text-sm focus-visible:ring-inset disabled:opacity-40 ' + ink;
        if (joined) return 'relative z-10 rounded-md text-xs disabled:opacity-40 ' + (size === 'sm' ? 'h-7 px-2.5 ' : 'h-10 px-3 ') + ink;
        return 'rounded-sm border px-2.5 py-1 text-xs ' + (active ? 'border-accent/70 bg-accent/15 ' : 'border-border bg-bg-tertiary hover:border-accent/40 ') + ink;
    };
    return (
        <div ref={containerRef} role="tablist" aria-label={label}
            className={`${container} ${className}`}>
            {joined && <div ref={indicatorRef} aria-hidden data-segment-indicator
                className="pointer-events-none absolute left-0 top-0 rounded-md border border-accent/60 bg-accent/15 opacity-0 transition-[transform,width,height] duration-200 ease-out motion-reduce:transition-none" />}
            {options.map((opt, i) => {
                const active = opt.value === value;
                const unavailable = disabled || opt.disabled;
                return (
                    <button key={opt.value} ref={el => { refs.current[i] = el; }} type="button" role="tab"
                        id={panelId ? panelId + '-tab-' + opt.value : undefined} aria-controls={panelId}
                        aria-selected={active} title={opt.title} tabIndex={active && !unavailable ? 0 : -1} disabled={unavailable}
                        onClick={() => select(i)}
                        onKeyDown={event => {
                            if (event.key === 'ArrowRight' || event.key === 'ArrowDown') { event.preventDefault(); move(i, 1); }
                            else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') { event.preventDefault(); move(i, -1); }
                            else if (event.key === 'Home' || event.key === 'End') {
                                event.preventDefault();
                                const indices = options.map((_, index) => index);
                                if (event.key === 'End') indices.reverse();
                                const next = indices.find(index => !options[index].disabled);
                                if (next !== undefined) select(next);
                            }
                        }}
                        className={`inline-flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default ${fill ? 'flex-1' : ''} ${tabStyle(active)} ${unavailable ? '' : 'cursor-pointer'}`}>
                        {opt.label}
                        {underline && active && <span aria-hidden className="absolute inset-x-0 -bottom-px h-0.5 bg-accent" />}
                    </button>
                );
            })}
        </div>
    );
}
