import type { OpenFile } from '../types';
import { baseName, fileBadge } from '../types';

export interface EditorTabsProps {
  files: OpenFile[];
  activeRel: string | null;
  onSelect: (rel: string) => void;
  onClose: (rel: string) => void;
}

export function EditorTabs({ files, activeRel, onSelect, onClose }: EditorTabsProps): React.JSX.Element {
  return (
    <div className="editor-tabs">
      {files.map((f) => {
        const badge = fileBadge(f.rel);
        const dirty = f.content !== f.saved;
        return (
          <div
            key={f.rel}
            className={`editor-tab ${activeRel === f.rel ? 'active' : ''}`}
            title={f.rel}
            onClick={() => onSelect(f.rel)}
            onAuxClick={(e) => {
              if (e.button === 1) onClose(f.rel);
            }}
          >
            <span className={`file-badge ${badge.cls}`}>{badge.text}</span>
            <span className="tab-name">{baseName(f.rel)}</span>
            {dirty && <span className="tab-dirty" title="未保存" />}
            <button
              type="button"
              className="tab-close"
              title="关闭"
              onClick={(e) => {
                e.stopPropagation();
                onClose(f.rel);
              }}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
