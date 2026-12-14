import { useEffect, useRef, useState } from 'react';
import { BROWSER_SIDEBAR_DEFAULTS } from '../../lib/defaults';
import { getCurrentPagePinDefaults, resolveIconUrl } from '../../lib/pin-utils';
import { THEME_PRESETS, type ThemeId } from '../../lib/themes';
import type { Pin, PinFormState, SidebarSide } from '../../lib/types';

const SIDE_OPTIONS: { id: SidebarSide; name: string }[] = [
  { id: 'left', name: 'Left' },
  { id: 'right', name: 'Right' }
];

interface SettingsPanelProps {
  open: boolean;
  pins: Pin[];
  panelWidth: number;
  theme: ThemeId;
  side: SidebarSide;
  editingPinId: string | null;
  pinForm: PinFormState;
  onClose: () => void;
  onPinFormChange: (form: PinFormState) => void;
  onSavePin: (event: React.FormEvent) => void;
  onPinCurrentPage: () => void;
  onQuickPinCurrentPage: () => void;
  onCancelEdit: () => void;
  onEditPin: (pin: Pin) => void;
  onDeletePin: (index: number) => void;
  onDragStart: (index: number) => void;
  onDragEnd: () => void;
  onDropPin: (index: number) => void;
  /** Fired on every slider input while dragging (live CSS-only update). */
  onPanelWidthChange: (width: number) => void;
  /** Fired once when the slider gesture ends (state + storage commit). */
  onPanelWidthCommit: (width: number) => void;
  /** Applies and persists an appearance preset (all tabs follow). */
  onThemeChange: (theme: ThemeId) => void;
  /** Docks the sidebar to the left or right window edge (all tabs follow). */
  onSideChange: (side: SidebarSide) => void;
  onReset: () => void;
}

/**
 * In-page settings panel: pin list (reorder / edit / delete), add-or-edit
 * form, panel-width slider, and reset. Form state is owned by SidebarApp.
 */
export function SettingsPanel({
  open,
  pins,
  panelWidth,
  theme,
  side,
  editingPinId,
  pinForm,
  onClose,
  onPinFormChange,
  onSavePin,
  onPinCurrentPage,
  onQuickPinCurrentPage,
  onCancelEdit,
  onEditPin,
  onDeletePin,
  onDragStart,
  onDragEnd,
  onDropPin,
  onPanelWidthChange,
  onPanelWidthCommit,
  onThemeChange,
  onSideChange,
  onReset
}: SettingsPanelProps) {
  const addFormRef = useRef<HTMLDivElement>(null);
  const currentPage = getCurrentPagePinDefaults();

  // Slider value is kept in local state so live dragging doesn't re-render the
  // whole sidebar app; the committed width syncs back through the prop.
  const [sliderWidth, setSliderWidth] = useState(panelWidth);
  useEffect(() => {
    setSliderWidth(panelWidth);
  }, [panelWidth]);

  return (
    <section className={`settings-panel${open ? ' open' : ''}`} part="settings-panel">
      <header className="panel-header">
        <span className="panel-title">Settings</span>
        <div className="panel-actions">
          <button
            className="panel-action-btn settings-close-btn"
            type="button"
            title="Close settings"
            onClick={onClose}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>
      </header>

      <div className="settings-body">
        <div className="settings-section">
          <h3 className="settings-heading">Appearance</h3>
          <div className="settings-theme-grid" role="radiogroup" aria-label="Theme">
            {THEME_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={preset.id === theme}
                data-theme={preset.id}
                className={`settings-theme-card${preset.id === theme ? ' selected' : ''}`}
                onClick={() => onThemeChange(preset.id)}
              >
                <span className="settings-theme-swatch" aria-hidden="true">
                  <span className="settings-theme-swatch-strip" />
                  <span className="settings-theme-swatch-accent" />
                </span>
                <span className="settings-theme-name">{preset.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="settings-section">
          <h3 className="settings-heading">Sidebar position</h3>
          <div className="settings-side-group" role="radiogroup" aria-label="Sidebar position">
            {SIDE_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={option.id === side}
                className={`settings-side-option${option.id === side ? ' selected' : ''}`}
                onClick={() => onSideChange(option.id)}
              >
                {option.name}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-section-header">
            <h3 className="settings-heading">Pinned websites</h3>
            <button
              className="settings-btn settings-btn-secondary settings-add-pin-btn"
              type="button"
              onClick={() => {
                onPinCurrentPage();
                addFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
              }}
            >
              + Add website
            </button>
          </div>
          <ul className="settings-pins-list">
            {pins.length === 0 ? (
              <li className="settings-empty">No pinned websites yet. Add one below.</li>
            ) : (
              pins.map((pin, index) => (
                <li
                  key={pin.id}
                  className={`settings-pin-item${editingPinId === pin.id ? ' editing' : ''}`}
                  draggable
                  onDragStart={() => onDragStart(index)}
                  onDragEnd={onDragEnd}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    onDropPin(index);
                  }}
                >
                  <span className="settings-pin-drag-handle" title="Drag to reorder">
                    ⠿
                  </span>
                  {pin.iconUrl ? (
                    <img className="settings-pin-icon" src={resolveIconUrl(pin.iconUrl)} alt="" />
                  ) : (
                    <span className="settings-pin-icon-fallback">{pin.name.charAt(0)}</span>
                  )}
                  <div className="settings-pin-info">
                    <div className="settings-pin-name">{pin.name}</div>
                    <div className="settings-pin-url">{pin.url}</div>
                  </div>
                  <div className="settings-pin-actions">
                    <button
                      className="settings-pin-edit"
                      type="button"
                      title="Edit"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={() => onEditPin(pin)}
                    >
                      ✎
                    </button>
                    <button
                      className="settings-pin-delete"
                      type="button"
                      title="Remove"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={() => onDeletePin(index)}
                    >
                      ✕
                    </button>
                  </div>
                </li>
              ))
            )}
          </ul>
          <p className="settings-hint">Drag to reorder pinned websites.</p>
        </div>

        <div className="settings-section" ref={addFormRef}>
          <h3 className="settings-heading settings-form-heading">
            {editingPinId ? 'Edit website' : 'Pin a new website'}
          </h3>

          {!editingPinId && (
            <div className="settings-current-page-card">
              <div className="settings-current-page-info">
                {currentPage.iconUrl ? (
                  <img
                    className="settings-current-page-icon"
                    src={currentPage.iconUrl}
                    alt=""
                  />
                ) : (
                  <span className="settings-current-page-icon-fallback">
                    {currentPage.name.charAt(0).toUpperCase()}
                  </span>
                )}
                <div className="settings-current-page-text">
                  <div className="settings-current-page-name">{currentPage.name}</div>
                  <div className="settings-current-page-url">{currentPage.url}</div>
                </div>
              </div>
              <div className="settings-current-page-actions">
                <button
                  className="settings-btn settings-btn-primary"
                  type="button"
                  onClick={onQuickPinCurrentPage}
                >
                  Pin current page
                </button>
                <button
                  className="settings-btn settings-btn-secondary"
                  type="button"
                  onClick={onPinCurrentPage}
                >
                  Edit before adding
                </button>
              </div>
            </div>
          )}

          <form className="settings-add-form" onSubmit={onSavePin}>
            <input
              className="settings-input"
              type="text"
              name="pinName"
              placeholder="Website name"
              maxLength={32}
              required
              value={pinForm.name}
              onChange={(e) => onPinFormChange({ ...pinForm, name: e.target.value })}
            />
            <input
              className="settings-input"
              type="text"
              name="pinUrl"
              placeholder="https://example.com"
              required
              spellCheck={false}
              autoCapitalize="off"
              value={pinForm.url}
              onChange={(e) => onPinFormChange({ ...pinForm, url: e.target.value })}
            />
            <input
              className="settings-input"
              type="text"
              name="pinIconUrl"
              placeholder="Icon URL (optional)"
              spellCheck={false}
              autoCapitalize="off"
              value={pinForm.iconUrl}
              onChange={(e) => onPinFormChange({ ...pinForm, iconUrl: e.target.value })}
            />
            <p className="settings-hint">Paste a direct link to a PNG, SVG, or JPG icon.</p>
            <div className="settings-form-actions">
              <button className="settings-btn settings-btn-primary settings-form-submit" type="submit">
                {editingPinId ? 'Save changes' : 'Add to sidebar'}
              </button>
              {editingPinId && (
                <button
                  className="settings-btn settings-btn-secondary settings-form-cancel"
                  type="button"
                  onClick={onCancelEdit}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </div>

        <div className="settings-section">
          <h3 className="settings-heading">Panel width</h3>
          <div className="settings-width-control">
            <input
              className="settings-width-range"
              type="range"
              min={BROWSER_SIDEBAR_DEFAULTS.PANEL_MIN_WIDTH}
              max={BROWSER_SIDEBAR_DEFAULTS.PANEL_MAX_WIDTH}
              step={10}
              value={sliderWidth}
              onChange={(e) => {
                const next = Number(e.target.value);
                setSliderWidth(next);
                onPanelWidthChange(next);
              }}
              onMouseUp={() => onPanelWidthCommit(sliderWidth)}
              onTouchEnd={() => onPanelWidthCommit(sliderWidth)}
              onKeyUp={() => onPanelWidthCommit(sliderWidth)}
            />
            <span className="settings-width-value">{sliderWidth}px</span>
          </div>
        </div>

        <button className="settings-btn settings-btn-secondary settings-reset-btn" type="button" onClick={onReset}>
          Reset to defaults
        </button>
      </div>
    </section>
  );
}
