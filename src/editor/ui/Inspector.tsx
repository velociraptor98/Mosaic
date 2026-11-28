import { useState } from "react";
import {
  getPath,
  isExposed,
  isOverridden,
  resolveObject,
  resolvePrefab,
} from "../../shared/prefabs";
import { DEFAULT_COLLIDE_WORLD_BOUNDS, bodyForSize, objectSize } from "../../shared/size";
import {
  DEFAULT_CAMERA,
  DEFAULT_WORLD_BOUNDS,
  type AssetDef,
  type SceneObject,
  type TileLayer,
} from "../../shared/types";
import { CheckField, JsonField, NumberField, SelectField, TextField } from "./fields";
import { DefinitionView, PrefabSection } from "./PrefabPanel";
import { ClassSection } from "./ClassSection";
import { Section } from "./Section";
import { platform } from "../platform";
import { useEditor, useLiveStoreVersion } from "./context";

/**
 * One panel that follows the selection: the selected objects' properties, or
 * the scene's when nothing is selected. A section appears only when it applies
 * to what is selected.
 */
export function Inspector() {
  const { store } = useEditor();
  useLiveStoreVersion(store);
  const selection = store.selection;
  const doc = store.prefabDoc;

  // What kind of thing is inspected; its name is the first field below.
  const one = selection.length === 1 ? resolveObject(store.project, selection[0]) : null;
  const heading = selection.length > 1
    ? `${selection.length} objects`
    : one
      ? [one.type, selection[0].prefab].filter(Boolean).join(" · ")
      : doc
        ? "Prefab"
        : "Scene";

  return (
    <aside className="panel inspector">
      <div className="panel-head" title={heading}>{heading}</div>
      <div className="panel-body">
        <div className="stack">
          {doc && (
            <Section id="definition" title={doc.base ? "Variant" : "Prefab"}>
              <DefinitionView />
            </Section>
          )}
          {selection.length ? <ObjectInspector /> : !doc && <SceneInspector />}
        </div>
      </div>
    </aside>
  );
}

/** The properties a multi-selection shares — the shared-schema intersection. */
function sharedValue<T>(objects: SceneObject[], path: string): T | undefined {
  if (!objects.length) return undefined;
  const first = JSON.stringify(getPath(objects[0], path));
  for (const obj of objects.slice(1)) {
    if (JSON.stringify(getPath(obj, path)) !== first) return undefined;
  }
  return getPath(objects[0], path) as T;
}

function ObjectInspector() {
  const { store, openDialog } = useEditor();
  const selection = store.selection;
  const multi = selection.length > 1;
  const obj = selection[0];
  const prefab = resolvePrefab(store.project, obj.prefab);
  const resolved = resolveObject(store.project, obj);
  const owners = selection
    .map((o) => resolvePrefab(store.project, o.prefab))
    .filter((p): p is NonNullable<typeof p> => !!p);

  /**
   * Why a field cannot be edited here, when it cannot.
   *
   * Only exposed fields are editable in a level — that is the contract the
   * prefab wrote. A multi-selection of mixed prefabs offers only what ALL of
   * them expose, because a field one of them owns is not editable for the set.
   */
  const lockedBy = (path: string): string | undefined => {
    if (!owners.length) return undefined;
    const blocking = owners.filter((p) => !isExposed(p, path));
    if (!blocking.length) return undefined;
    const names = [...new Set(blocking.map((p) => p.name))].join(", ");
    return `Owned by ${names} — expose it in prefab edit mode to change it per instance.`;
  };

  const commit = (path: string, value: unknown, label?: string) => {
    if (multi) store.setObjectsProp(selection.map((o) => o.id), path, value, label);
    else store.setObjectProp(obj.id, path, value, label);
  };

  const marked = (path: string) => !!prefab && isOverridden(obj, path);
  const revert = (path: string) => store.revertOverride(obj.id, path);

  const num = (path: string, label: string, step = 1) => {
    const value = sharedValue<number>(selection, path) ?? 0;
    return (
      <NumberField
        key={path}
        label={label}
        value={value}
        step={step}
        marked={marked(path)}
        locked={lockedBy(path)}
        onRevert={() => revert(path)}
        onCommit={(v) => commit(path, v, `Set ${label}`)}
      />
    );
  };

  const plain = !store.prefabDoc && selection.every((o) => !o.prefab);
  const hasData = Object.keys(resolved.data ?? {}).length > 0;

  return (
    <>
      {!multi && (
        <TextField label="Name" value={obj.name} onCommit={(v) => commit("name", v, "Rename")} />
      )}

      <Section id="transform" title="Transform">
        <div className="grid2">
          {num("x", "X")}
          {num("y", "Y")}
          {num("rotation", "Rotation°")}
          {num("scaleX", "Scale X", 0.05)}
          {num("scaleY", "Scale Y", 0.05)}
          {num("originX", "Origin X", 0.05)}
          {num("originY", "Origin Y", 0.05)}
        </div>
        <CheckField
          label="Visible"
          value={sharedValue<boolean>(selection, "visible") ?? true}
          marked={marked("visible")}
          locked={lockedBy("visible")}
          onRevert={() => revert("visible")}
          onCommit={(v) => commit("visible", v, "Toggle visibility")}
        />
      </Section>

      {!multi && resolved.text && (
        <Section id="text" title="Text">
          <TextFields obj={obj} def={resolved.text} onCommit={commit} locked={lockedBy} />
        </Section>
      )}

      {!multi && !resolved.text && (
        <Section id="appearance" title="Appearance">
          <TextureFields
            obj={obj}
            resolved={resolved}
            onCommit={commit}
            marked={marked}
            locked={lockedBy}
          />
        </Section>
      )}

      <PhysicsSection
        selection={selection}
        resolved={resolved}
        group={
          <SelectField
            label="Group"
            value={sharedValue<string>(selection, "group") ?? ""}
            marked={marked("group")}
            locked={lockedBy("group")}
            onRevert={() => revert("group")}
            options={[
              { value: "", label: "(none)" },
              ...store.project.groups.map((g) => ({ value: g, label: g })),
            ]}
            onCommit={(v) => commit("group", v || undefined, "Set group")}
          />
        }
      />

      <SpawnSection selection={selection} resolved={resolved} onCommit={commit} locked={lockedBy} />

      {!multi && <PrefabSection obj={obj} />}
      {!multi && <ClassSection obj={obj} />}

      {!multi && (
        <Section id="data" title="Data" defaultOpen={hasData}>
          <JsonField
            label="Per-instance properties"
            value={resolved.data}
            locked={lockedBy("data")}
            onCommit={(v) => commit("data", v, "Edit data")}
          />
        </Section>
      )}

      <div className="row">
        <button className="ghost" onClick={() => store.duplicateObjects(selection.map((o) => o.id))}>
          Duplicate
        </button>
        {plain && (
          <button className="ghost" onClick={() => openDialog("prefab")}>
            Make prefab…
          </button>
        )}
        <button className="danger" onClick={() => store.deleteObjects(selection.map((o) => o.id))}>
          Delete
        </button>
      </div>
    </>
  );
}

/**
 * Everything the editor can say about a piece of text. `fixed` is the one that
 * makes a HUD a HUD: pinned to the camera, so it stays put while the level
 * scrolls under it.
 */
function TextFields({
  obj,
  def,
  onCommit,
  locked,
}: {
  obj: SceneObject;
  def: NonNullable<SceneObject["text"]>;
  onCommit: (path: string, value: unknown, label?: string) => void;
  locked: (path: string) => string | undefined;
}) {
  void obj;
  return (
    <>
      <div className="field json">
        <span className="field-label">Content</span>
        <textarea
          rows={3}
          value={def.content}
          disabled={!!locked("text.content")}
          onChange={(e) => onCommit("text.content", e.target.value, "Edit text")}
        />
      </div>
      <div className="grid2">
        <TextField
          label="Font"
          value={def.fontFamily}
          locked={locked("text.fontFamily")}
          onCommit={(v) => onCommit("text.fontFamily", v, "Set font")}
        />
        <NumberField
          label="Size"
          value={def.fontSize}
          locked={locked("text.fontSize")}
          onCommit={(v) => onCommit("text.fontSize", v, "Set font size")}
        />
      </div>
      <div className="grid2">
        <TextField
          label="Colour"
          value={def.color}
          locked={locked("text.color")}
          onCommit={(v) => onCommit("text.color", v, "Set colour")}
        />
        <SelectField
          label="Align"
          value={def.align}
          locked={locked("text.align")}
          options={[
            { value: "left", label: "Left" },
            { value: "center", label: "Centre" },
            { value: "right", label: "Right" },
          ]}
          onCommit={(v) => onCommit("text.align", v, "Set alignment")}
        />
      </div>
      <NumberField
        label="Wrap width (0 = none)"
        value={def.wrapWidth}
        locked={locked("text.wrapWidth")}
        onCommit={(v) => onCommit("text.wrapWidth", v, "Set wrap width")}
      />
      <CheckField
        label="Pin to camera (HUD)"
        value={!!def.fixed}
        locked={locked("text.fixed")}
        onCommit={(v) => onCommit("text.fixed", v || undefined, "Pin to camera")}
      />
    </>
  );
}

/**
 * What an object does the moment it exists: the animation it plays and the
 * sound it makes. Both are content rather than behaviour — anything
 * conditional is a script. Hidden when the project has neither.
 */
function SpawnSection({
  selection,
  resolved,
  onCommit,
  locked,
}: {
  selection: SceneObject[];
  resolved: SceneObject;
  onCommit: (path: string, value: unknown, label?: string) => void;
  locked: (path: string) => string | undefined;
}) {
  const { store } = useEditor();
  const anims = store.project.anims;
  const clips = selection.length === 1 ? store.project.assets.filter((a) => a.kind === "audio") : [];
  if (!anims.length && !clips.length) return null;
  const missing = resolved.playOnSpawn && !anims.some((a) => a.key === resolved.playOnSpawn);

  return (
    <Section id="spawn" title="On spawn">
      {anims.length > 0 && (
        <SelectField
          label="Animation"
          value={resolved.playOnSpawn ?? ""}
          options={[
            { value: "", label: "(none)" },
            ...anims.map((a) => ({ value: a.key, label: `${a.key} · ${a.frames.length}f @ ${a.fps}fps` })),
          ]}
          onCommit={(v) =>
            store.setObjectsProp(
              selection.map((o) => o.id),
              "playOnSpawn",
              v || undefined,
              "Set animation",
            )
          }
        />
      )}
      {missing && (
        <div className="banner error">No animation called "{resolved.playOnSpawn}".</div>
      )}
      {clips.length > 0 && (
        <SelectField
          label="Sound"
          value={resolved.sounds?.spawn ?? ""}
          locked={locked("sounds.spawn")}
          options={[
            { value: "", label: "(none)" },
            ...clips.map((a) => ({ value: a.key, label: a.key })),
          ]}
          onCommit={(v) => onCommit("sounds.spawn", v || undefined, "Set spawn sound")}
        />
      )}
    </Section>
  );
}

function TextureFields({
  obj,
  resolved,
  onCommit,
  marked,
  locked,
}: {
  obj: SceneObject;
  resolved: SceneObject;
  onCommit: (path: string, value: unknown, label?: string) => void;
  marked: (path: string) => boolean;
  locked: (path: string) => string | undefined;
}) {
  const { store } = useEditor();
  const textures = store.project.assets.filter((a) => a.kind !== "audio");
  const current = textures.find((a) => a.key === resolved.texture);
  const frames = current?.frames ?? [];
  void obj;

  return (
    <>
      <SelectField
        label="Texture"
        value={resolved.texture ?? ""}
        marked={marked("texture")}
        locked={locked("texture")}
        options={[
          { value: "", label: "(none)" },
          ...textures.map((a) => ({ value: a.key, label: a.key })),
        ]}
        onCommit={(v) => onCommit("texture", v || undefined, "Set texture")}
      />
      {frames.length > 0 && (
        <SelectField
          label="Frame"
          value={resolved.frame ?? ""}
          marked={marked("frame")}
          locked={locked("frame")}
          options={[
            { value: "", label: "(base)" },
            ...frames.map((f) => ({ value: f.name, label: f.name })),
          ]}
          onCommit={(v) => onCommit("frame", v || undefined, "Set frame")}
        />
      )}
    </>
  );
}

/** The Arcade body, and the group the layout hands the object back in. */
function PhysicsSection({
  selection,
  resolved,
  group,
}: {
  selection: SceneObject[];
  resolved: SceneObject;
  group: React.ReactNode;
}) {
  const { store } = useEditor();
  const body = resolved.body;
  const set = (path: string, value: unknown) =>
    store.setObjectsProp(selection.map((o) => o.id), path, value, "Edit body");

  return (
    <Section id="physics" title="Physics">
      <CheckField
        label="Arcade body"
        value={!!body}
        onCommit={(on) =>
          set("body", on ? bodyForSize(objectSize(store.project, resolved)) : undefined)
        }
      />
      {body && (
        <>
          <SelectField
            label="Shape"
            value={body.shape}
            options={[
              { value: "box", label: "Box" },
              { value: "circle", label: "Circle" },
            ]}
            onCommit={(v) => set("body.shape", v)}
          />
          {body.shape === "box" ? (
            <div className="grid2">
              <NumberField label="Width" value={body.width} onCommit={(v) => set("body.width", v)} />
              <NumberField label="Height" value={body.height} onCommit={(v) => set("body.height", v)} />
            </div>
          ) : (
            <NumberField label="Radius" value={body.radius} onCommit={(v) => set("body.radius", v)} />
          )}
          <div className="grid2">
            <NumberField label="Offset X" value={body.offsetX} onCommit={(v) => set("body.offsetX", v)} />
            <NumberField label="Offset Y" value={body.offsetY} onCommit={(v) => set("body.offsetY", v)} />
          </div>
          <NumberField label="Bounce" value={body.bounce} step={0.05} onCommit={(v) => set("body.bounce", v)} />
          <CheckField label="Immovable" value={body.immovable} onCommit={(v) => set("body.immovable", v)} />
          <CheckField label="Allow gravity" value={body.allowGravity} onCommit={(v) => set("body.allowGravity", v)} />
          <CheckField
            label="Collide with world bounds"
            value={body.collideWorldBounds ?? DEFAULT_COLLIDE_WORLD_BOUNDS}
            onCommit={(v) => set("body.collideWorldBounds", v)}
          />
        </>
      )}
      {group}
    </Section>
  );
}

/**
 * The scene's terrain: the active tile layer, and the Tiled maps the project
 * has. Nothing here edits a tile. A map is opened in Tiled, saved there, and
 * redrawn here the moment it is.
 */
function useOpenInTiled() {
  const { store, workspace } = useEditor();
  return (asset: AssetDef) => {
    const root = workspace.location?.root;
    if (!root) {
      store.setStatus("Opening a map in Tiled needs the project to be a folder on disk");
      return;
    }
    void platform.openInTiled(root, asset.path).then((result) => {
      store.setStatus(
        result.ok
          ? `Opened ${asset.path} in ${result.via === "tiled" ? "Tiled" : "its default app"}`
          : `Could not open ${asset.path} — ${result.error ?? "is Tiled installed?"}`,
      );
    });
  };
}

function TileLayerSection() {
  const { store } = useEditor();
  const open = useOpenInTiled();
  const layer = store.activeLayer;
  if (layer?.kind !== "tile") return null;
  const active = layer as TileLayer;
  const current = store.project.assets.find((a) => a.kind === "tilemap" && a.key === active.map);

  return (
    <Section
      id="tile-layer"
      title={`Layer · ${active.name}`}
      aside={
        current && (
          <button className="mini add" onClick={() => open(current)}>
            Open in Tiled ↗
          </button>
        )
      }
    >
      <div className="kv">
        <span>Map</span>
        <code>{current?.path ?? active.map}</code>
      </div>
      <div className="kv">
        <span>Tiled layer</span>
        <code>{active.layer}</code>
      </div>
      {!current?.tilemap && <div className="banner error">This layer's map is missing.</div>}
      {current?.tilemap && !current.tilemap.layers.includes(active.layer) && (
        <div className="banner error">
          {current.path} has no tile layer called "{active.layer}".
        </div>
      )}
    </Section>
  );
}

function MapsSection() {
  const { store, openDialog } = useEditor();
  const open = useOpenInTiled();
  const maps = store.project.assets.filter((a) => a.kind === "tilemap");

  return (
    <Section
      id="maps"
      title={<>Tiled maps <span className="count">{maps.length}</span></>}
      aside={
        <button className="mini add" onClick={() => openDialog("import")}>
          + Import
        </button>
      }
    >
      {maps.map((asset) => {
        const info = asset.tilemap;
        const placed = store.scene?.layers.filter((l) => l.kind === "tile" && l.map === asset.key).length ?? 0;
        return (
          <div key={asset.id} className="map-card">
            <div className="map-head">
              <code title={asset.path}>{asset.path.split("/").pop()}</code>
              {info && (
                <span className="muted">
                  {info.cols}×{info.rows} · {info.tileWidth}px
                </span>
              )}
            </div>
            {info ? (
              <>
                {!info.collides && <div className="hint">No tile has the collides property.</div>}
                {(info.issues ?? []).map((issue) => (
                  <div key={issue} className="banner warn">
                    {issue}
                  </div>
                ))}
              </>
            ) : (
              <div className="banner error">Not readable as a Tiled map.</div>
            )}
            <div className="row">
              <button className="ghost" onClick={() => open(asset)}>
                Open in Tiled ↗
              </button>
              {info && placed < info.layers.length && (
                <button className="ghost" onClick={() => store.addTilemap(asset.key)}>
                  {placed ? "Add new layers" : "Add to scene"}
                </button>
              )}
            </div>
          </div>
        );
      })}
    </Section>
  );
}

/**
 * The project's groups: names an object can be tagged with. The layout hands
 * each one back as an arcade group, so a group is how the scene's code says
 * "every brick" without naming sixty of them.
 */
function GroupList() {
  const { store } = useEditor();
  const [draft, setDraft] = useState("");
  const counts = new Map<string, number>();
  for (const scene of store.project.scenes) {
    for (const obj of scene.objects) {
      const group = resolveObject(store.project, obj).group;
      if (group) counts.set(group, (counts.get(group) ?? 0) + 1);
    }
  }
  const add = () => {
    if (!draft.trim()) return;
    store.addGroup(draft);
    setDraft("");
  };

  return (
    <Section id="groups" title={<>Groups <span className="count">{store.project.groups.length}</span></>}>
      {store.project.groups.map((group) => (
        <div key={group} className="group-row">
          <input
            defaultValue={group}
            title="Rename — every object in the group follows"
            onBlur={(e) => store.renameGroup(group, e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
          />
          <span className="count">{counts.get(group) ?? 0}</span>
          <button className="mini danger" title={`Remove ${group}`} onClick={() => store.removeGroup(group)}>
            ×
          </button>
        </div>
      ))}
      <div className="group-row">
        <input
          value={draft}
          placeholder="new group"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") add();
          }}
        />
        <button className="mini" onClick={add}>
          + add
        </button>
      </div>
    </Section>
  );
}

/**
 * The camera, as scene data.
 *
 * A level that scrolls is the normal case, and it used to be unauthorable —
 * the exporter set a background colour and world bounds and nothing else, so
 * following the player meant hand-written code in every scene.
 */
function CameraFields() {
  const { store } = useEditor();
  const scene = store.scene!;
  const cam = scene.settings.camera ?? DEFAULT_CAMERA;
  const named = scene.objects.map((o) => o.name);

  const set = (patch: Partial<typeof cam>) =>
    store.transact("Camera settings", () => {
      scene.settings.camera = { ...cam, ...patch };
    });

  return (
    <Section id="camera" title="Camera">
      <SelectField
        label="Follow"
        value={cam.follow}
        options={[
          { value: "", label: "(fixed camera)" },
          ...named.map((n) => ({ value: n, label: n })),
        ]}
        onCommit={(v) => set({ follow: v })}
      />
      {cam.follow && !named.includes(cam.follow) && (
        <div className="banner error">
          Nothing here is called "{cam.follow}".
        </div>
      )}
      {cam.follow && (
        <>
          <div className="grid2">
            <NumberField label="Lerp X" value={cam.lerpX} step={0.05} onCommit={(v) => set({ lerpX: v })} />
            <NumberField label="Lerp Y" value={cam.lerpY} step={0.05} onCommit={(v) => set({ lerpY: v })} />
          </div>
          <div className="grid2">
            <NumberField label="Deadzone W" value={cam.deadzoneWidth} onCommit={(v) => set({ deadzoneWidth: v })} />
            <NumberField label="Deadzone H" value={cam.deadzoneHeight} onCommit={(v) => set({ deadzoneHeight: v })} />
          </div>
        </>
      )}
      <NumberField label="Zoom" value={cam.zoom} step={0.1} onCommit={(v) => set({ zoom: v })} />
      <CheckField
        label="Clamp to scene bounds"
        value={cam.clampToBounds}
        onCommit={(v) => set({ clampToBounds: v })}
      />
    </Section>
  );
}

/** Looping background music, which is content and not a line of create(). */
function MusicFields() {
  const { store } = useEditor();
  const scene = store.scene!;
  const clips = store.project.assets.filter((a) => a.kind === "audio");
  const music = scene.settings.music;

  const set = (patch: Partial<NonNullable<typeof music>> | null) =>
    store.transact("Scene music", () => {
      if (patch === null) delete scene.settings.music;
      else scene.settings.music = { key: "", volume: 1, loop: true, ...music, ...patch };
    });

  if (!clips.length) return null;
  return (
    <Section id="music" title="Music">
          <SelectField
            label="Track"
            value={music?.key ?? ""}
            options={[
              { value: "", label: "(none)" },
              ...clips.map((a) => ({ value: a.key, label: a.key })),
            ]}
            onCommit={(v) => (v ? set({ key: v }) : set(null))}
          />
          {music?.key && (
            <div className="grid2">
              <NumberField
                label="Volume"
                value={music.volume}
                step={0.05}
                onCommit={(v) => set({ volume: Math.max(0, Math.min(1, v)) })}
              />
              <CheckField label="Loop" value={music.loop} onCommit={(v) => set({ loop: v })} />
            </div>
          )}
    </Section>
  );
}

function SceneInspector() {
  const { store } = useEditor();
  const scene = store.scene;
  if (!scene) return <div className="empty">No scene.</div>;

  const set = (patch: Partial<typeof scene.settings>) =>
    store.transact("Scene settings", () => Object.assign(scene.settings, patch));
  const bounds = scene.settings.bounds ?? DEFAULT_WORLD_BOUNDS;
  const issues = store.validate();

  return (
    <>
      <TileLayerSection />

      <Section id="scene" title="Scene">
        <TextField label="Name" value={scene.name} onCommit={(v) => store.renameScene(scene.key, v)} />
        <div className="grid2">
          <NumberField label="Width" value={scene.settings.width} onCommit={(v) => set({ width: v })} />
          <NumberField label="Height" value={scene.settings.height} onCommit={(v) => set({ height: v })} />
          <NumberField label="Grid" value={scene.settings.gridSize} onCommit={(v) => set({ gridSize: v })} />
          <NumberField label="Gravity Y" value={scene.settings.gravityY} onCommit={(v) => set({ gravityY: v })} />
        </div>
        <TextField
          label="Background"
          value={scene.settings.backgroundColor}
          onCommit={(v) => set({ backgroundColor: v })}
        />
        <span className="field-label">Solid world edges</span>
        <div className="grid2">
          {(["left", "right", "top", "bottom"] as const).map((side) => (
            <CheckField
              key={side}
              label={side[0].toUpperCase() + side.slice(1)}
              value={bounds[side]}
              onCommit={(v) => set({ bounds: { ...bounds, [side]: v } })}
            />
          ))}
        </div>
      </Section>

      <CameraFields />
      <MusicFields />
      <MapsSection />
      <GroupList />

      {issues.length > 0 && (
        <Section id="problems" title={<>Problems <span className="count">{issues.length}</span></>}>
          {issues.map((issue, i) => (
            <div key={i} className={`banner ${issue.level}`}>
              {issue.message}
            </div>
          ))}
        </Section>
      )}

      {store.project.scenes.length > 1 && (
        <div className="row">
          <button className="danger" onClick={() => store.deleteScene(scene.key)}>
            Delete scene
          </button>
        </div>
      )}
    </>
  );
}
