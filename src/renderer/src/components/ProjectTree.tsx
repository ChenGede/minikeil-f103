import { useState } from 'react';
import type { ProjectState } from '../../../shared/types';
import { baseName, fileBadge } from '../types';

export interface ProjectTreeProps {
  project: ProjectState;
  activeRel: string | null;
  onOpen: (rel: string) => void;
  onAction: (action: string) => void;
}

export function ProjectTree({ project, activeRel, onOpen, onAction }: ProjectTreeProps): React.JSX.Element {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (name: string): void => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };

  const ldFiles = [project.data.linker.flash, project.data.linker.sram].filter((x): x is string => !!x);
  const groups = [
    ...project.data.groups.map((g) => ({ name: g.name, files: g.files })),
    ...(ldFiles.length ? [{ name: '链接脚本', files: ldFiles }] : [])
  ];

  return (
    <aside className="project-pane">
      <div className="pane-header">
        <span className="pane-title">Project</span>
        <div className="pane-actions">
          <button type="button" className="mini-btn" title="添加源文件" onClick={() => onAction('addFiles')}>
            ＋
          </button>
          <button type="button" className="mini-btn" title="工程选项" onClick={() => onAction('options')}>
            ⚙
          </button>
        </div>
      </div>

      <div className="proj-summary">
        <div className="proj-name" title={project.filePath}>
          {project.data.name}
        </div>
        <div className="proj-sub">
          目标：{project.data.device}
          <span className={`mode-chip ${project.data.download.mode}`}>{project.data.download.mode === 'sram' ? 'SRAM 模式' : 'Flash 模式'}</span>
        </div>
      </div>

      {!project.valid && project.problems.length > 0 && (
        <div className="proj-problems" title={project.problems.join('\n')}>
          工程有 {project.problems.length} 条警告：{project.problems[0]}
        </div>
      )}

      {project.notes && project.notes.length > 0 && (
        <div className="proj-notes" title={project.notes.join('\n')}>
          Keil 导入提示（{project.notes.length} 条）：{project.notes[0]}
        </div>
      )}

      <div className="tree">
        {groups.length === 0 && <div className="tree-empty">工程中还没有源文件。</div>}
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.name);
          return (
            <div key={g.name} className="tree-group">
              <button type="button" className="tree-group-head" onClick={() => toggle(g.name)}>
                <span className="tree-caret">{isCollapsed ? '▸' : '▾'}</span>
                <span className="tree-group-name">{g.name}</span>
                <span className="tree-count">{g.files.length}</span>
              </button>
              {!isCollapsed &&
                g.files.map((rel) => {
                  const badge = fileBadge(rel);
                  return (
                    <button
                      key={rel}
                      type="button"
                      className={`tree-file ${activeRel === rel ? 'active' : ''}`}
                      title={rel}
                      onClick={() => onOpen(rel)}
                    >
                      <span className={`file-badge ${badge.cls}`}>{badge.text}</span>
                      <span className="tree-file-name">{baseName(rel)}</span>
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>

      <div className="tree-footer">
        <button type="button" className="link-btn" onClick={() => onAction('addFiles')}>
          + 添加文件
        </button>
        <button type="button" className="link-btn" disabled={!activeRel} onClick={() => onAction('removeFile')}>
          移除当前
        </button>
      </div>
    </aside>
  );
}
