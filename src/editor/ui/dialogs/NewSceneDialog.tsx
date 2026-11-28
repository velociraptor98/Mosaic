import { useState } from "react";
import { SCENE_TEMPLATES, type TemplateId } from "../../store/templates";
import { uniqueKey } from "../../store/ids";
import { Dialog } from "./Dialog";
import { ImportPhaserDialog } from "./ImportPhaserDialog";
import { useEditor, useWorkspace } from "../context";
import { platform } from "../../platform";
import type { GameScene } from "../../project/adopt";

/**
 * A scene comes from one of two places: a scene class already in the game's
 * code that has no layout yet, or a template. Templates write a real scene
 * file with the camera, tilemap layer and player already wired, so a new level
 * starts from a runnable state.
 */
export function NewSceneDialog({ onClose }: { onClose: () => void }) {
  const { store, workspace } = useEditor();
  useWorkspace(workspace);
  const [name, setName] = useState("Level 02");
  const [template, setTemplate] = useState<TemplateId>("platformer");
  const [importing, setImporting] = useState<GameScene | null>(null);

  const key = uniqueKey(name, store.project.scenes.map((s) => s.key));
  const unlaid = workspace.isOpen ? workspace.unlaidScenes : [];

  if (importing) return <ImportPhaserDialog target={importing} onClose={onClose} />;

  return (
    <Dialog
      title="New scene"
      onClose={onClose}
      footer={
        <>
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary"
            onClick={() => {
              store.createScene(name, template);
              onClose();
            }}
          >
            Create scene
          </button>
        </>
      }
    >
      {unlaid.length > 0 && (
        <>
          <div className="section-title">In your code</div>
          {unlaid.map((scene) => (
            <div key={`${scene.src}::${scene.name}`} className="variant-row">
              <span className="name" title={`${scene.src}:${scene.line}`}>
                {scene.name}
              </span>
              <span className="meta">{scene.src.split("/").pop()}</span>
              <button
                className="mini"
                title="Write an empty layout beside this class"
                onClick={() => {
                  void workspace.layOut(scene);
                  onClose();
                }}
              >
                + layout
              </button>
              {platform.canImportPhaser && (
                <button
                  className="mini"
                  title="Run the game once and start the layout from what create() builds"
                  onClick={() => setImporting(scene)}
                >
                  import
                </button>
              )}
            </div>
          ))}
          <div className="section-title">From a template</div>
        </>
      )}
      <label className="field">
        <span className="field-label">Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      <p className="hint">
        File: <code>{store.project.config.paths.scenes}/{key}.scene.json</code>
      </p>

      <div className="template-grid">
        {SCENE_TEMPLATES.map((t) => (
          <button
            key={t.id}
            className={`template ${template === t.id ? "active" : ""}`}
            onClick={() => setTemplate(t.id)}
          >
            <strong>{t.label}</strong>
            <span>{t.blurb}</span>
          </button>
        ))}
      </div>
    </Dialog>
  );
}
