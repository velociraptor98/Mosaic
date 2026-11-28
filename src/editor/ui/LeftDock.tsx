import { useState } from "react";
import { childrenOf } from "../../shared/transform";
import type { SceneObject } from "../../shared/types";
import { prefabUsage } from "../../shared/propagate";
import { useEditor, useStoreVersion } from "./context";

/**
 * The scene being edited, and the prefabs it is built from. Scenes themselves
 * are switched from the menu bar.
 */
export function LeftDock() {
  const { store } = useEditor();
  useStoreVersion(store);

  return (
    <aside className="panel left-dock">
      <SceneTree />
      <PrefabList />
    </aside>
  );
}

/**
 * The scene's layers, top first, each with its objects under it: draw order
 * and hierarchy in one list. Click a layer to make it the one new objects go
 * on; drag a row onto another to reparent it, or onto the heading to unparent.
 */
function SceneTree() {
  const { store } = useEditor();
  const scene = store.scene;
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  if (!scene) return <div className="panel-body empty">No scene.</div>;

  const doc = store.prefabDoc;
  const selection = new Set(store.view.selection);
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };

  const renderRow = (obj: SceneObject, depth: number) => {
    const kids = childrenOf(scene, obj.id);
    return (
      <div key={obj.id}>
        <div
          className={`outliner-row ${selection.has(obj.id) ? "active" : ""} ${dropId === obj.id ? "drop" : ""}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          draggable
          onDragStart={() => setDragId(obj.id)}
          onDragOver={(e) => {
            e.preventDefault();
            setDropId(obj.id);
          }}
          onDragLeave={() => setDropId((d) => (d === obj.id ? null : d))}
          onDrop={(e) => {
            e.preventDefault();
            if (dragId && dragId !== obj.id) store.reparent([dragId], obj.id);
            setDragId(null);
            setDropId(null);
          }}
          onClick={(e) =>
            e.shiftKey ? store.toggleSelection(obj.id) : store.setSelection([obj.id])
          }
          onDoubleClick={() => {
            store.setSelection([obj.id]);
            store.frameSelection();
          }}
          title="Double-click to bring it into view (F)"
        >
          <span className="glyph">{glyphFor(obj, store, doc?.rootId)}</span>
          <span className="name">{obj.name}</span>
          {obj.prefab && <span className="meta">{obj.prefab}</span>}
          <button
            className="mini"
            title={obj.visible ? "Hide" : "Show"}
            onClick={stop(() => store.setObjectProp(obj.id, "visible", !obj.visible, "Toggle visibility"))}
          >
            {obj.visible ? "◉" : "○"}
          </button>
        </div>
        {kids.map((kid) => renderRow(kid, depth + 1))}
      </div>
    );
  };

  return (
    <>
      <div
        className="panel-head split"
        onDragOver={(e) => e.preventDefault()}
        onDrop={() => {
          // On the isolated stage there is no "outside the prefab" to drop
          // onto: everything on it is part of the definition.
          if (dragId && !doc) store.reparent([dragId], null);
          setDragId(null);
        }}
      >
        <span>{doc ? "Prefab" : "Scene"}</span>
        <span>
          <button className="mini" onClick={() => store.groupSelection()} title="Group selection (Ctrl/⌘G)">
            group
          </button>
          <button className="mini" onClick={() => store.addLayer()} title="Add an object layer">
            + layer
          </button>
        </span>
      </div>
      <div className="panel-body tree">
        {scene.layers
          .slice()
          .reverse()
          .map((layer) => (
            <div key={layer.id}>
              <div
                className={`layer-row ${store.view.activeLayerId === layer.id ? "active" : ""}`}
                onClick={() => {
                  store.setActiveLayer(layer.id);
                  store.setSelection([]);
                }}
              >
                <button
                  className="mini"
                  title={layer.visible ? "Hide layer" : "Show layer"}
                  onClick={stop(() => store.updateLayer(layer.id, { visible: !layer.visible }))}
                >
                  {layer.visible ? "◉" : "○"}
                </button>
                <button
                  className="mini"
                  title={layer.locked ? "Unlock layer" : "Lock layer (ignores pointer events)"}
                  onClick={stop(() => store.updateLayer(layer.id, { locked: !layer.locked }))}
                >
                  {layer.locked ? "🔒" : "🔓"}
                </button>
                <span className="glyph">{layer.kind === "tile" ? "▦" : "◻"}</span>
                <span className="name">{layer.name}</span>
                <span className="hover-only">
                  <button className="mini" title="Move up" onClick={stop(() => store.moveLayer(layer.id, 1))}>
                    ↑
                  </button>
                  <button className="mini" title="Move down" onClick={stop(() => store.moveLayer(layer.id, -1))}>
                    ↓
                  </button>
                  <button className="mini danger" title="Remove layer" onClick={stop(() => store.removeLayer(layer.id))}>
                    ×
                  </button>
                </span>
              </div>
              {layer.kind === "object" &&
                scene.objects
                  .filter((o) => o.layerId === layer.id && !o.parentId)
                  .map((obj) => renderRow(obj, 1))}
            </div>
          ))}
      </div>
    </>
  );
}

/**
 * The pieces a scene is built from. Click one to arm the place tool; bases
 * come first, each with the variants that resolve from it indented under it.
 */
function PrefabList() {
  const { store } = useEditor();
  const placement = store.ui.placement;
  const prefabs = store.project.prefabs
    .filter((p) => !p.base)
    .flatMap((base) => [base, ...store.variantsOf(base.name)]);

  return (
    <>
      <div className="panel-head split">
        <span>
          Prefabs <span className="count">{prefabs.length}</span>
        </span>
      </div>
      <div className="panel-body tree prefab-list">
        {prefabs.length === 0 && <div className="empty">No prefabs yet.</div>}
        {prefabs.map((prefab) => {
          const count = prefabUsage(store.project, prefab.name).reduce((n, u) => n + u.count, 0);
          const armed = placement?.kind === "prefab" && placement.id === prefab.name;
          const open = store.prefabDoc?.name === prefab.name;
          return (
            <div
              key={prefab.name}
              className={`outliner-row ${armed || open ? "active" : ""}`}
              style={prefab.base ? { paddingLeft: 22 } : undefined}
              onClick={() => store.setUi({ tool: "place", placement: { kind: "prefab", id: prefab.name } })}
              onDoubleClick={() => store.openPrefab(prefab.name)}
              title={prefab.base ? `Variant of ${prefab.base}` : `${prefab.exposed.length} exposed`}
            >
              <span className="glyph">{prefab.base ? "◈" : "◆"}</span>
              <span className="name">{prefab.name}</span>
              {count > 0 && <span className="meta">{count}×</span>}
              <span className="hover-only">
                <button
                  className="mini"
                  title="Edit the definition"
                  onClick={(e) => {
                    e.stopPropagation();
                    store.openPrefab(prefab.name);
                  }}
                >
                  ◆
                </button>
                <button
                  className="mini danger"
                  title="Delete prefab"
                  onClick={(e) => {
                    e.stopPropagation();
                    store.deletePrefab(prefab.name);
                  }}
                >
                  ×
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/** ◆ the definition's root · ⬡ a nested instance · ◈ an instance of a variant. */
function glyphFor(
  obj: SceneObject,
  store: { resolvePrefab: (name: string | undefined) => { base?: string } | undefined },
  rootId?: string,
): string {
  if (rootId && obj.id === rootId) return "◆";
  if (obj.prefab) return store.resolvePrefab(obj.prefab)?.base ? "◈" : "⬡";
  return obj.type === "container" ? "▣" : "◻";
}
