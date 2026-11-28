import Phaser from "phaser";
import { resolveObject, resolvePrefab } from "../../shared/prefabs";
import { worldTransform } from "../../shared/transform";
import type { Layer, SceneObject, TileLayer } from "../../shared/types";
import type { EditorBridge } from "../bridge";
import type { ProjectStore } from "../store/project";
import { edgeCandidates, snapPoint } from "./snapping";
import { syncTextures } from "./textures";

export interface EditorSceneInit {
  store: ProjectStore;
  bridge: EditorBridge;
}

/** One Tiled map, parsed by Phaser, shared by every layer the scene places from it. */
interface MapView {
  map: Phaser.Tilemaps.Tilemap;
  tilesets: Phaser.Tilemaps.Tileset[];
  /** The map's revision and the textures it found, so a change to either rebuilds. */
  signature: string;
}

interface TileLayerView {
  layer: Phaser.Tilemaps.TilemapLayer;
  signature: string;
}

type DragKind = "move" | "scale" | "body" | "marquee" | "pan" | null;

const HANDLE_SIZE = 8;
const SNAP_THRESHOLD_PX = 6;

/**
 * Canvas gizmos, from the Tokyo Night ramps in tokens.css. Everything that is
 * about the selection is the one blue, told apart by VALUE and by line style
 * (bodies are dashed) rather than by more hues; containers take the second
 * accent, as they do in the panels.
 */
const INK = {
  grid: 0x16161e, // bg_dark
  bounds: 0x7aa2f7, // accent
  selection: 0x7aa2f7, // accent
  handle: 0x3e4e75, // accent-400
  body: 0x2f3954, // accent-300, dashed
  guide: 0xafc7fa, // accent-800
  marquee: 0x7aa2f7, // accent
  container: 0xbb9af7, // accent-2
} as const;

/** Phaser's Graphics has no dash support; bodies want one. */
function dashedRect(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  dash: number,
): void {
  const run = (ax: number, ay: number, bx: number, by: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.floor(len / dash));
    const dx = (bx - ax) / steps;
    const dy = (by - ay) / steps;
    for (let i = 0; i < steps; i += 2) {
      g.lineBetween(ax + dx * i, ay + dy * i, ax + dx * (i + 1), ay + dy * (i + 1));
    }
  };
  run(x, y, x + w, y);
  run(x + w, y, x + w, y + h);
  run(x + w, y + h, x, y + h);
  run(x, y + h, x, y);
}

function dashedCircle(
  g: Phaser.GameObjects.Graphics,
  cx: number,
  cy: number,
  r: number,
  dash: number,
): void {
  const steps = Math.max(8, Math.floor((2 * Math.PI * r) / dash));
  for (let i = 0; i < steps; i += 2) {
    const a0 = (i / steps) * Math.PI * 2;
    const a1 = ((i + 1) / steps) * Math.PI * 2;
    g.lineBetween(
      cx + Math.cos(a0) * r,
      cy + Math.sin(a0) * r,
      cx + Math.cos(a1) * r,
      cy + Math.sin(a1) * r,
    );
  }
}

/**
 * The WYSIWYG canvas: a real Phaser scene rendering the real scene data, with
 * the editor's tools layered on top. It reads and writes the ProjectStore
 * directly — the store, not this scene, is the source of truth.
 */
export class EditorScene extends Phaser.Scene {
  private store!: ProjectStore;
  private bridge!: EditorBridge;

  private tileViews = new Map<string, TileLayerView>();
  private mapViews = new Map<string, MapView>();
  private sprites = new Map<string, Phaser.GameObjects.Sprite>();
  private gridGfx!: Phaser.GameObjects.Graphics;
  private overlayGfx!: Phaser.GameObjects.Graphics;

  private needsSync = true;
  private texturesReady = false;
  private unsubscribe: (() => void) | null = null;

  private drag: DragKind = null;
  private dragStart = { x: 0, y: 0 };
  private dragOrigin = new Map<string, { x: number; y: number }>();
  private dragScaleOrigin = new Map<string, { scaleX: number; scaleY: number; w: number; h: number }>();
  private dragBodyOrigin: { width: number; height: number; offsetX: number; offsetY: number } | null = null;
  private handleIndex = -1;
  private marquee = { x: 0, y: 0, w: 0, h: 0 };
  private guides: { x: number | null; y: number | null } = { x: null, y: null };
  /** Prefab resolution memo, rebuilt only when the store actually changes. */
  private resolvedCache = new Map<string, { obj: SceneObject; at: number }>();
  private resolvedRevision = -1;
  private altDown = false;
  private spaceDown = false;
  /** The last frame request answered; see ProjectStore.frameSelection. */
  private framed = 0;

  constructor() {
    super("EditorScene");
  }

  init(data: EditorSceneInit): void {
    this.store = data.store;
    this.bridge = data.bridge;
  }

  create(): void {
    // create() can run more than once, so the caches from a previous run must
    // not survive into this one.
    this.tileViews.clear();
    this.mapViews.clear();
    this.sprites.clear();
    this.drag = null;
    this.guides = { x: null, y: null };
    this.needsSync = true;

    this.gridGfx = this.add.graphics().setDepth(50);
    this.overlayGfx = this.add.graphics().setDepth(10000);

    syncTextures(this, this.store.project, () => {
      this.texturesReady = true;
      this.needsSync = true;
    });

    this.unsubscribe = this.store.subscribe(() => {
      this.needsSync = true;
    });

    this.wireInput();
    this.applyCamera();

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.unsubscribe?.();
      this.unsubscribe = null;
    });
  }

  /**
   * The overlay redraws every frame, so resolution is memoised per store
   * revision rather than cloning prefab instances 60 times a second. A preview
   * (a drag in flight) re-resolves only the objects it moved.
   */
  private resolved(obj: SceneObject): SceneObject {
    if (!obj.prefab) return obj;
    if (this.resolvedRevision !== this.store.revision) {
      this.resolvedCache.clear();
      this.resolvedRevision = this.store.revision;
    }
    const hit = this.resolvedCache.get(obj.id);
    if (hit && hit.at >= (this.store.previewed.get(obj.id) ?? 0)) return hit.obj;
    const resolved = resolveObject(this.store.project, obj);
    this.resolvedCache.set(obj.id, { obj: resolved, at: this.store.version });
    return resolved;
  }

  /** Every object in the scene, resolved — `resolvedIndex`, through the memo. */
  private resolvedIndex(scene: { objects: SceneObject[] }): Map<string, SceneObject> {
    return new Map(scene.objects.map((o) => [o.id, this.resolved(o)]));
  }

  update(): void {
    if (this.needsSync) {
      this.needsSync = false;
      this.syncAll();
    }
    this.drawOverlay();
  }

  // -------------------------------------------------------------------
  // Sync: store -> canvas
  // -------------------------------------------------------------------

  private syncAll(): void {
    const scene = this.store.scene;
    if (!scene) return;
    if (!this.texturesReady) syncTextures(this, this.store.project, () => (this.texturesReady = true));
    else syncTextures(this, this.store.project);

    this.cameras.main.setBackgroundColor(scene.settings.backgroundColor);
    this.applyCamera();
    this.syncTileLayers();
    this.syncSprites();
    this.answerFrameRequest();
    this.drawGrid();
  }

  /**
   * Fits the selection — or the whole scene, with nothing selected — in view.
   *
   * Zooms out as far as it takes to fit, but never zooms in past 100% unless
   * the view already was: framing one small sprite at 400% loses the level
   * around it, which is the thing you were trying to find it in.
   */
  private answerFrameRequest(): void {
    const request = this.store.ui.frameRequest;
    if (request === this.framed) return;
    this.framed = request;
    const scene = this.store.scene;
    if (!scene) return;

    // The selection and everything under it: a container is framed by its parts.
    const wanted = new Set(this.store.view.selection);
    for (let grew = true; grew; ) {
      grew = false;
      for (const obj of scene.objects) {
        if (obj.parentId && wanted.has(obj.parentId) && !wanted.has(obj.id)) {
          wanted.add(obj.id);
          grew = true;
        }
      }
    }
    let box: Phaser.Geom.Rectangle | null = null;
    for (const id of wanted) {
      const sprite = this.sprites.get(id);
      if (!sprite) continue;
      const b = sprite.getBounds();
      box = box ? Phaser.Geom.Rectangle.Union(box, b, box) : b;
    }
    box ??= new Phaser.Geom.Rectangle(0, 0, scene.settings.width, scene.settings.height);

    const cam = this.cameras.main;
    const pad = 64;
    const fit = Math.min(cam.width / (box.width + pad * 2), cam.height / (box.height + pad * 2));
    const zoom = Phaser.Math.Clamp(Math.min(fit, Math.max(cam.zoom, 1)), 0.2, 4);
    cam.setZoom(zoom);
    cam.centerOn(box.centerX, box.centerY);
    this.store.setCamera({ x: cam.scrollX, y: cam.scrollY, zoom });
  }

  private applyCamera(): void {
    const { camera } = this.store.view;
    const cam = this.cameras.main;
    cam.setZoom(camera.zoom);
    cam.setScroll(camera.x, camera.y);
  }

  /**
   * Tile layers are drawn by Phaser's own Tiled parser, from the same map
   * file the game loads — so what shows here is what `tilemapTiledJSON` will
   * show there. Nothing about a tile is editable: that is Tiled's job.
   */
  private syncTileLayers(): void {
    const scene = this.store.scene!;
    const seen = new Set<string>();
    const usedMaps = new Set<string>();

    scene.layers.forEach((layer, depth) => {
      if (layer.kind !== "tile") return;
      seen.add(layer.id);
      const tile = layer as TileLayer;
      const mapView = this.mapView(tile.map);
      if (!mapView) return;
      usedMaps.add(tile.map);

      const signature = `${mapView.signature}/${tile.layer}`;
      let view = this.tileViews.get(tile.id);
      if (view && view.signature !== signature) {
        view.layer.destroy(false);
        this.tileViews.delete(tile.id);
        view = undefined;
      }
      if (!view) {
        // A layer the map no longer has is simply not drawn; the Layers panel
        // and validation both say why.
        if (mapView.map.getLayerIndexByName(tile.layer) === null) return;
        const created = mapView.map.createLayer(tile.layer, mapView.tilesets, 0, 0);
        if (!created) return;
        view = { layer: created as Phaser.Tilemaps.TilemapLayer, signature };
        this.tileViews.set(tile.id, view);
      }
      if (!view) return;

      view.layer.setDepth(depth * 100);
      view.layer.setVisible(layer.visible);
      view.layer.setAlpha(this.layerAlpha(layer));
    });

    // Only the view goes. destroy() on its own also takes the layer's data
    // out of the map, and the map is shared: another scene placing the same
    // layer — Title and Level_01 both drawing Level_01's Ground — then found
    // nothing to create, and drew an empty canvas after a scene switch.
    for (const [id, view] of [...this.tileViews]) {
      if (seen.has(id)) continue;
      view.layer.destroy(false);
      this.tileViews.delete(id);
    }
    for (const [key, view] of [...this.mapViews]) {
      if (usedMaps.has(key)) continue;
      view.map.destroy();
      this.mapViews.delete(key);
    }
  }

  /** The Phaser tilemap for a Tiled map, rebuilt when the file or its art changes. */
  private mapView(key: string): MapView | null {
    const data = this.store.tilemapData(key);
    const info = this.store.project.assets.find((a) => a.kind === "tilemap" && a.key === key)?.tilemap;
    if (!data || !info) return null;

    // Tilesets whose image has arrived. One that has not is left out, and the
    // signature changes when it does, so the layer redraws with it.
    const ready = info.tilesets.filter((t) => t.image && this.textures.exists(t.image));
    const signature = `${key}@${this.store.tilemapRevision(key)}:${ready.map((t) => t.image).join(",")}`;
    const existing = this.mapViews.get(key);
    if (existing?.signature === signature) return existing;

    if (existing) {
      // The layers belong to the old map; they go first.
      for (const [id, view] of [...this.tileViews]) {
        if (!view.signature.startsWith(`${existing.signature}/`)) continue;
        view.layer.destroy();
        this.tileViews.delete(id);
      }
      existing.map.destroy();
      this.mapViews.delete(key);
    }
    if (!ready.length) return null;

    const cacheKey = `mosaic-map:${key}`;
    this.cache.tilemap.remove(cacheKey);
    this.cache.tilemap.add(cacheKey, {
      format: Phaser.Tilemaps.Formats.TILED_JSON,
      // Phaser's parser writes into what it is given.
      data: structuredClone(data),
    });
    const map = this.make.tilemap({ key: cacheKey });
    const tilesets = ready
      .map((t) => map.addTilesetImage(t.name, t.image!))
      .filter((t): t is Phaser.Tilemaps.Tileset => !!t);
    const view: MapView = { map, tilesets, signature };
    this.mapViews.set(key, view);
    return view;
  }

  private layerAlpha(layer: Layer): number {
    const active = this.store.view.activeLayerId;
    if (!active || layer.id === active) return 1;
    return layer.locked ? 0.45 : 1;
  }

  private syncSprites(): void {
    const scene = this.store.scene!;
    // Resolved, so a prefab instance composes its DEFINITION's scale and
    // rotation rather than the stale copy stored on the instance.
    const index = this.resolvedIndex(scene);
    const seen = new Set<string>();
    const layerDepth = new Map(scene.layers.map((l, i) => [l.id, i]));

    scene.objects.forEach((raw, i) => {
      const obj = this.resolved(raw);
      if (obj.type === "container") return;
      const layer = scene.layers.find((l) => l.id === raw.layerId);
      if (!layer) return;

      // Text is drawn on the canvas like anything else, so what you author is
      // what you see. It is kept in the same map as the sprites: selection,
      // handles and dragging all read from there and need no special case.
      if (obj.text) {
        seen.add(raw.id);
        this.syncText(raw, obj, index, layer, layerDepth.get(raw.layerId) ?? 0, i);
        return;
      }

      const key = obj.texture;
      if (!key || !this.textures.exists(key)) return;
      seen.add(raw.id);

      let sprite = this.sprites.get(raw.id);
      const frame = obj.frame && this.textures.get(key).has(obj.frame) ? obj.frame : undefined;
      if (!sprite) {
        sprite = this.add.sprite(0, 0, key, frame);
        sprite.setData("id", raw.id);
        this.sprites.set(raw.id, sprite);
      } else if (sprite.texture.key !== key || (frame && sprite.frame.name !== frame)) {
        sprite.setTexture(key, frame);
      }

      const world = worldTransform(index.get(raw.id) ?? raw, index);
      sprite.setPosition(world.x, world.y);
      sprite.setRotation(Phaser.Math.DegToRad(world.rotation));
      sprite.setScale(world.scaleX, world.scaleY);
      sprite.setOrigin(obj.originX, obj.originY);
      sprite.setVisible(obj.visible && layer.visible);
      sprite.setAlpha(layer.locked ? 0.4 : 1);
      sprite.setDepth((layerDepth.get(raw.layerId) ?? 0) * 100 + 1 + i * 0.01);
    });

    for (const [id, sprite] of [...this.sprites]) {
      if (seen.has(id)) continue;
      sprite.destroy();
      this.sprites.delete(id);
    }
  }

  /**
   * A text object, created or updated in place. Restyling recreates it — a
   * Phaser Text caches its own metrics, and setting a style on the old one
   * leaves the bounds stale, which the selection box would then draw wrong.
   */
  private syncText(
    raw: SceneObject,
    obj: SceneObject,
    index: Map<string, SceneObject>,
    layer: Layer,
    layerDepth: number,
    order: number,
  ): void {
    const def = obj.text!;
    const signature = JSON.stringify([def.content, def.fontFamily, def.fontSize, def.color, def.align, def.wrapWidth, def.stroke, def.strokeThickness, def.backgroundColor]);
    let text = this.sprites.get(raw.id) as unknown as Phaser.GameObjects.Text | undefined;

    if (!text || text.getData("textSignature") !== signature) {
      text?.destroy();
      text = this.add.text(0, 0, def.content, {
        fontFamily: def.fontFamily,
        fontSize: `${def.fontSize}px`,
        color: def.color,
        align: def.align,
        ...(def.backgroundColor ? { backgroundColor: def.backgroundColor } : {}),
        ...(def.wrapWidth > 0 ? { wordWrap: { width: def.wrapWidth } } : {}),
      });
      if (def.stroke && def.strokeThickness) text.setStroke(def.stroke, def.strokeThickness);
      text.setData("id", raw.id);
      text.setData("textSignature", signature);
      this.sprites.set(raw.id, text as unknown as Phaser.GameObjects.Sprite);
    }

    const world = worldTransform(index.get(raw.id) ?? raw, index);
    text.setPosition(world.x, world.y);
    text.setRotation(Phaser.Math.DegToRad(world.rotation));
    text.setScale(world.scaleX, world.scaleY);
    text.setOrigin(obj.originX, obj.originY);
    text.setVisible(obj.visible && layer.visible);
    text.setAlpha(layer.locked ? 0.4 : 1);
    text.setDepth(layerDepth * 100 + 1 + order * 0.01);
  }

  private drawGrid(): void {
    const scene = this.store.scene!;
    const g = this.gridGfx;
    g.clear();
    if (!this.store.ui.showGrid) return;
    const size = scene.settings.gridSize;
    const w = scene.settings.width;
    const h = scene.settings.height;
    g.lineStyle(1, INK.grid, 0.08);
    for (let x = 0; x <= w; x += size) g.lineBetween(x, 0, x, h);
    for (let y = 0; y <= h; y += size) g.lineBetween(0, y, w, y);
    g.lineStyle(1, INK.bounds, 0.85);
    g.strokeRect(0, 0, w, h);
  }

  // -------------------------------------------------------------------
  // Overlay: selection, handles, bodies, guides, marquee
  // -------------------------------------------------------------------

  private drawOverlay(): void {
    const scene = this.store.scene;
    const g = this.overlayGfx;
    g.clear();
    if (!scene) return;
    const zoom = this.cameras.main.zoom || 1;

    this.drawPrefabStage(g, zoom);
    this.drawMissingPrefabs(g, zoom);

    if (this.store.ui.showBodies) {
      g.lineStyle(1 / zoom, INK.body, 0.85);
      for (const obj of scene.objects) {
        const resolved = this.resolved(obj);
        if (!resolved.body) continue;
        const sprite = this.sprites.get(obj.id);
        if (!sprite) continue;
        this.strokeBody(g, sprite, resolved);
      }
    }

    const selected = this.store.selection;
    for (const obj of selected) {
      const sprite = this.sprites.get(obj.id);
      if (sprite) {
        const b = sprite.getBounds();
        g.lineStyle(1.5 / zoom, INK.selection, 1);
        g.strokeRect(b.x, b.y, b.width, b.height);
      } else if (obj.type === "container") {
        const world = worldTransform(obj, this.selectionIndex(scene));
        g.lineStyle(1.5 / zoom, INK.container, 1);
        g.strokeRect(world.x - 12, world.y - 12, 24, 24);
        g.lineBetween(world.x - 18, world.y, world.x + 18, world.y);
        g.lineBetween(world.x, world.y - 18, world.x, world.y + 18);
      }
    }

    if (selected.length === 1) {
      const sprite = this.sprites.get(selected[0].id);
      if (sprite) {
        const size = HANDLE_SIZE / zoom;
        g.fillStyle(INK.handle, 1);
        for (const p of this.handlePoints(sprite)) {
          g.fillRect(p.x - size / 2, p.y - size / 2, size, size);
        }
      }
      if (this.store.ui.showBodies) {
        const resolved = this.resolved(selected[0]);
        const sprite2 = this.sprites.get(selected[0].id);
        if (resolved.body && sprite2) {
          const size = HANDLE_SIZE / zoom;
          g.fillStyle(INK.body, 1);
          for (const p of this.bodyHandlePoints(sprite2, resolved)) {
            g.fillRect(p.x - size / 2, p.y - size / 2, size, size);
          }
        }
      }
    }

    if (this.guides.x !== null) {
      g.lineStyle(1 / zoom, INK.guide, 1);
      g.lineBetween(this.guides.x, 0, this.guides.x, scene.settings.height);
    }
    if (this.guides.y !== null) {
      g.lineStyle(1 / zoom, INK.guide, 1);
      g.lineBetween(0, this.guides.y, scene.settings.width, this.guides.y);
    }

    if (this.drag === "marquee") {
      g.lineStyle(1 / zoom, INK.marquee, 1);
      g.fillStyle(INK.marquee, 0.12);
      g.fillRect(this.marquee.x, this.marquee.y, this.marquee.w, this.marquee.h);
      g.strokeRect(this.marquee.x, this.marquee.y, this.marquee.w, this.marquee.h);
    }

  }

  /**
   * The isolated stage's own drawing: the box the prefab occupies and the
   * origin it will be placed by. Both are drawn here because they are the two
   * things an instance CANNOT fix later — a level can move a slime, but it
   * cannot move where the slime's feet are.
   */
  private drawPrefabStage(g: Phaser.GameObjects.Graphics, zoom: number): void {
    const doc = this.store.prefabDoc;
    if (!doc) return;
    const stage = this.store.prefabStage();
    if (!stage) return;

    const x = stage.anchorX + stage.bounds.x;
    const y = stage.anchorY + stage.bounds.y;
    if (stage.bounds.width > 0 && stage.bounds.height > 0) {
      g.lineStyle(1 / zoom, INK.bounds, 0.6);
      dashedRect(g, x, y, stage.bounds.width, stage.bounds.height, 6 / zoom);
    }

    // The origin, as a cross on the anchor: 0.5 / 1.0 means "placed by its
    // feet", and that is worth seeing rather than reading.
    const arm = 10 / zoom;
    g.lineStyle(1.5 / zoom, INK.handle, 0.9);
    g.lineBetween(stage.anchorX - arm, stage.anchorY, stage.anchorX + arm, stage.anchorY);
    g.lineBetween(stage.anchorX, stage.anchorY - arm, stage.anchorX, stage.anchorY + arm);
  }

  /**
   * An instance whose definition is gone keeps its position and its overrides,
   * and says so with a box. Silently drawing nothing would look like the
   * object had been deleted, which is the one thing that did not happen.
   */
  private drawMissingPrefabs(g: Phaser.GameObjects.Graphics, zoom: number): void {
    const scene = this.store.scene;
    if (!scene) return;
    for (const obj of scene.objects) {
      // The memo hands back the raw object exactly when its definition is gone.
      if (!obj.prefab || this.resolved(obj) !== obj) continue;
      const world = worldTransform(obj, this.selectionIndex(scene));
      g.lineStyle(1.5 / zoom, INK.body, 0.9);
      dashedRect(g, world.x - 16, world.y - 16, 32, 32, 5 / zoom);
      g.lineBetween(world.x - 16, world.y - 16, world.x + 16, world.y + 16);
      g.lineBetween(world.x + 16, world.y - 16, world.x - 16, world.y + 16);
    }
  }

  private indexCache: { revision: number; map: Map<string, SceneObject> } | null = null;

  /** Raw objects by id. A preview moves objects in place, so it keeps this valid. */
  private selectionIndex(scene: { objects: SceneObject[] }): Map<string, SceneObject> {
    if (this.indexCache?.revision !== this.store.revision) {
      this.indexCache = {
        revision: this.store.revision,
        map: new Map(scene.objects.map((o) => [o.id, o])),
      };
    }
    return this.indexCache.map;
  }

  private strokeBody(
    g: Phaser.GameObjects.Graphics,
    sprite: Phaser.GameObjects.Sprite,
    obj: SceneObject,
  ): void {
    const body = obj.body!;
    const left = sprite.x - sprite.displayWidth * sprite.originX + body.offsetX;
    const top = sprite.y - sprite.displayHeight * sprite.originY + body.offsetY;
    const dash = 4 / (this.cameras.main.zoom || 1);
    if (body.shape === "circle") {
      dashedCircle(g, left + body.radius, top + body.radius, body.radius, dash);
    } else {
      dashedRect(g, left, top, body.width, body.height, dash);
    }
  }

  private handlePoints(sprite: Phaser.GameObjects.Sprite) {
    const b = sprite.getBounds();
    return [
      { x: b.left, y: b.top },
      { x: b.right, y: b.top },
      { x: b.right, y: b.bottom },
      { x: b.left, y: b.bottom },
    ];
  }

  private bodyHandlePoints(sprite: Phaser.GameObjects.Sprite, obj: SceneObject) {
    const body = obj.body!;
    const left = sprite.x - sprite.displayWidth * sprite.originX + body.offsetX;
    const top = sprite.y - sprite.displayHeight * sprite.originY + body.offsetY;
    const w = body.shape === "circle" ? body.radius * 2 : body.width;
    const h = body.shape === "circle" ? body.radius * 2 : body.height;
    return [
      { x: left, y: top },
      { x: left + w, y: top },
      { x: left + w, y: top + h },
      { x: left, y: top + h },
      { x: left + w / 2, y: top + h / 2 },
    ];
  }

  // -------------------------------------------------------------------
  // Input
  // -------------------------------------------------------------------

  private wireInput(): void {
    this.input.mouse?.disableContextMenu();

    this.input.on("pointerdown", (p: Phaser.Input.Pointer) => this.onPointerDown(p));
    this.input.on("pointermove", (p: Phaser.Input.Pointer) => this.onPointerMove(p));
    this.input.on("pointerup", (p: Phaser.Input.Pointer) => this.onPointerUp(p));

    this.input.on(
      "wheel",
      (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
        const cam = this.cameras.main;
        const before = cam.getWorldPoint(p.x, p.y);
        const zoom = Phaser.Math.Clamp(cam.zoom * (dy > 0 ? 0.9 : 1.1), 0.2, 4);
        cam.setZoom(zoom);
        const after = cam.getWorldPoint(p.x, p.y);
        cam.setScroll(cam.scrollX + (before.x - after.x), cam.scrollY + (before.y - after.y));
        this.store.setCamera({ x: cam.scrollX, y: cam.scrollY, zoom });
      },
    );

    const keyboard = this.input.keyboard;
    keyboard?.on("keydown-ALT", () => (this.altDown = true));
    keyboard?.on("keyup-ALT", () => (this.altDown = false));
    keyboard?.on("keydown-SPACE", () => (this.spaceDown = true));
    keyboard?.on("keyup-SPACE", () => (this.spaceDown = false));
  }

  /** Alt suspends snapping for a single drag rather than requiring a toggle. */
  private snapEnabled(): boolean {
    return this.store.ui.snap !== this.altDown;
  }

  private onPointerDown(p: Phaser.Input.Pointer): void {
    const scene = this.store.scene;
    if (!scene) return;
    this.bridge.send("requestFocus", undefined);

    if (p.middleButtonDown() || this.spaceDown) {
      this.drag = "pan";
      this.dragStart = { x: p.x, y: p.y };
      return;
    }

    const tool = this.store.ui.tool;

    if (tool === "place") {
      this.placeAt(p);
      return;
    }

    // --- select tool ---
    const selected = this.store.selection;

    if (selected.length === 1 && this.store.ui.showBodies) {
      const resolved = this.resolved(selected[0]);
      const sprite = this.sprites.get(selected[0].id);
      if (resolved.body && sprite) {
        const idx = this.hitHandle(p, this.bodyHandlePoints(sprite, resolved));
        if (idx >= 0) {
          this.drag = "body";
          this.handleIndex = idx;
          this.dragStart = { x: p.worldX, y: p.worldY };
          this.dragBodyOrigin = { ...resolved.body };
          this.store.beginStroke("Resize body");
          return;
        }
      }
    }

    if (selected.length === 1) {
      const sprite = this.sprites.get(selected[0].id);
      if (sprite) {
        const idx = this.hitHandle(p, this.handlePoints(sprite));
        if (idx >= 0) {
          this.drag = "scale";
          this.handleIndex = idx;
          this.dragStart = { x: p.worldX, y: p.worldY };
          this.dragScaleOrigin.clear();
          this.dragScaleOrigin.set(selected[0].id, {
            scaleX: selected[0].scaleX,
            scaleY: selected[0].scaleY,
            w: sprite.width,
            h: sprite.height,
          });
          this.store.beginStroke("Scale");
          return;
        }
      }
    }

    const hit = this.hitObject(p);
    if (hit) {
      const view = this.store.view;
      if (p.event instanceof MouseEvent && (p.event.shiftKey || p.event.metaKey)) {
        this.store.toggleSelection(hit.id);
      } else if (!view.selection.includes(hit.id)) {
        this.store.setSelection([hit.id]);
      }
      this.drag = "move";
      this.dragStart = { x: p.worldX, y: p.worldY };
      this.dragOrigin.clear();
      for (const obj of this.store.selection) {
        this.dragOrigin.set(obj.id, { x: obj.x, y: obj.y });
      }
      this.store.beginStroke("Move");
      return;
    }

    this.drag = "marquee";
    this.dragStart = { x: p.worldX, y: p.worldY };
    this.marquee = { x: p.worldX, y: p.worldY, w: 0, h: 0 };
    if (!(p.event instanceof MouseEvent && p.event.shiftKey)) this.store.setSelection([]);
  }

  private onPointerMove(p: Phaser.Input.Pointer): void {
    const scene = this.store.scene;
    if (!scene) return;

    // The cell under the pointer, on a tile layer: it is how a position in the
    // editor is matched to a tile in Tiled.
    const layer = this.store.activeLayer;
    const grid =
      layer?.kind === "tile"
        ? this.store.project.assets.find((a) => a.kind === "tilemap" && a.key === layer.map)?.tilemap
        : undefined;
    this.bridge.send("cursor", {
      x: Math.round(p.worldX),
      y: Math.round(p.worldY),
      col: grid ? Math.floor(p.worldX / grid.tileWidth) : -1,
      row: grid ? Math.floor(p.worldY / grid.tileHeight) : -1,
    });

    switch (this.drag) {
      case "pan": {
        const cam = this.cameras.main;
        cam.setScroll(
          cam.scrollX - (p.x - this.dragStart.x) / cam.zoom,
          cam.scrollY - (p.y - this.dragStart.y) / cam.zoom,
        );
        this.dragStart = { x: p.x, y: p.y };
        this.store.setCamera({ x: cam.scrollX, y: cam.scrollY });
        break;
      }
      case "move":
        this.dragMove(p);
        break;
      case "scale":
        this.dragScale(p);
        break;
      case "body":
        this.dragBody(p);
        break;
      case "marquee":
        this.marquee = {
          x: Math.min(this.dragStart.x, p.worldX),
          y: Math.min(this.dragStart.y, p.worldY),
          w: Math.abs(p.worldX - this.dragStart.x),
          h: Math.abs(p.worldY - this.dragStart.y),
        };
        break;
      default:
        break;
    }
  }

  private onPointerUp(p: Phaser.Input.Pointer): void {
    switch (this.drag) {
      case "move":
      case "scale":
      case "body":
        this.store.endStroke();
        this.guides = { x: null, y: null };
        this.bridge.send("snapHit", { x: null, y: null });
        break;
      case "marquee": {
        const picked = this.objectsIn(this.marquee);
        const additive = p.event instanceof MouseEvent && p.event.shiftKey;
        this.store.setSelection(
          additive ? [...this.store.view.selection, ...picked] : picked,
        );
        break;
      }
      default:
        break;
    }
    this.drag = null;
    this.handleIndex = -1;
  }

  // -------------------------------------------------------------------
  // Tools
  // -------------------------------------------------------------------

  /**
   * Placement drops the object at the pointer, snapped, on the active object
   * layer, and selects it so the next move needs no re-click.
   */
  private placeAt(p: Phaser.Input.Pointer): void {
    const placement = this.store.ui.placement;
    if (!placement) {
      this.store.setStatus("Pick something in the asset dock first");
      return;
    }
    const point = this.snapWorld(p.worldX, p.worldY);
    this.guides = { x: null, y: null };

    if (placement.kind === "prefab") {
      // Dragging the DEFINITION in: the node references the prefab and starts
      // with an empty overrides map, so it is a link and not a copy. It is
      // named for the prefab, because "what is this" is the first question a
      // level designer asks of a box on a canvas.
      const prefab = resolvePrefab(this.store.project, placement.id);
      if (!prefab) {
        this.store.setStatus(`Prefab "${placement.id}" has no definition to place`);
        return;
      }
      // A prefab cannot contain itself, directly or through a variant: the
      // definition would have no bottom to resolve from.
      const doc = this.store.prefabDoc;
      if (doc && prefab.chain.includes(doc.name)) {
        this.store.setStatus(
          `${placement.id} resolves from ${doc.name} — a prefab cannot contain itself`,
        );
        return;
      }
      this.store.addObject({
        type: prefab.root.type,
        name: prefab.name,
        x: point.x,
        y: point.y,
        prefab: prefab.name,
        overrides: {},
        texture: prefab.root.texture,
        frame: prefab.root.frame,
        data: {},
      });
      return;
    }

    const asset = this.store.project.assets.find((a) => a.id === placement.id);
    if (!asset) return;
    // A plain sprite of an imported (or placeholder) image. It has no "type":
    // an object is art plus the components put on it.
    this.store.addObject({
      type: "sprite",
      name: asset.key,
      x: point.x,
      y: point.y,
      texture: asset.key,
      frame: placement.frame,
      data: {},
    });
  }

  private dragMove(p: Phaser.Input.Pointer): void {
    const dx = p.worldX - this.dragStart.x;
    const dy = p.worldY - this.dragStart.y;
    const selection = this.store.selection;
    if (!selection.length) return;

    const primary = selection[0];
    const origin = this.dragOrigin.get(primary.id);
    if (!origin) return;

    let targetX = origin.x + dx;
    let targetY = origin.y + dy;
    if (this.snapEnabled()) {
      const snapped = this.snapWorld(targetX, targetY, primary.id);
      targetX = snapped.x;
      targetY = snapped.y;
    } else {
      this.guides = { x: null, y: null };
    }

    const appliedDx = targetX - origin.x;
    const appliedDy = targetY - origin.y;
    for (const obj of selection) {
      const start = this.dragOrigin.get(obj.id);
      if (!start) continue;
      this.store.previewTransform(obj.id, start.x + appliedDx, start.y + appliedDy);
      this.bridge.send("transformPreview", {
        id: obj.id,
        x: start.x + appliedDx,
        y: start.y + appliedDy,
      });
    }
  }

  private dragScale(p: Phaser.Input.Pointer): void {
    const obj = this.store.selection[0];
    const origin = obj && this.dragScaleOrigin.get(obj.id);
    if (!obj || !origin) return;
    const dx = p.worldX - this.dragStart.x;
    const dy = p.worldY - this.dragStart.y;
    const signX = this.handleIndex === 0 || this.handleIndex === 3 ? -1 : 1;
    const signY = this.handleIndex === 0 || this.handleIndex === 1 ? -1 : 1;
    const nextW = Math.max(4, origin.w * Math.abs(origin.scaleX) + dx * signX * 2);
    const nextH = Math.max(4, origin.h * Math.abs(origin.scaleY) + dy * signY * 2);
    obj.scaleX = Math.round((nextW / origin.w) * 100) / 100;
    obj.scaleY = Math.round((nextH / origin.h) * 100) / 100;
    this.store.touch([obj.id]);
  }

  /**
   * The body draws over the sprite so the gap between art and collision is
   * visible while you drag it, and the numbers stay live in the Inspector.
   */
  private dragBody(p: Phaser.Input.Pointer): void {
    const obj = this.store.selection[0];
    if (!obj || !this.dragBodyOrigin) return;
    const body = obj.body ?? this.resolved(obj).body;
    if (!body) return;
    const dx = p.worldX - this.dragStart.x;
    const dy = p.worldY - this.dragStart.y;
    const origin = this.dragBodyOrigin;

    const next = { ...origin };
    if (this.handleIndex === 4) {
      next.offsetX = Math.round(origin.offsetX + dx);
      next.offsetY = Math.round(origin.offsetY + dy);
    } else {
      const signX = this.handleIndex === 0 || this.handleIndex === 3 ? -1 : 1;
      const signY = this.handleIndex === 0 || this.handleIndex === 1 ? -1 : 1;
      next.width = Math.max(2, Math.round(origin.width + dx * signX));
      next.height = Math.max(2, Math.round(origin.height + dy * signY));
      if (signX < 0) next.offsetX = Math.round(origin.offsetX + dx);
      if (signY < 0) next.offsetY = Math.round(origin.offsetY + dy);
    }

    const radius = Math.max(2, Math.round(Math.min(next.width, next.height) / 2));
    this.store.setObjectProp(
      obj.id,
      "body",
      { ...body, ...next, radius },
      "Resize body",
    );
    this.bridge.send("bodyPreview", {
      id: obj.id,
      width: next.width,
      height: next.height,
      offsetX: next.offsetX,
      offsetY: next.offsetY,
    });
  }

  // -------------------------------------------------------------------
  // Hit testing + snapping
  // -------------------------------------------------------------------

  /** Walks visible AND unlocked layers top-down, like the spec says. */
  private hitObject(p: Phaser.Input.Pointer): SceneObject | null {
    const scene = this.store.scene!;
    const order = [...scene.layers].reverse();
    for (const layer of order) {
      if (!layer.visible || layer.locked || layer.kind !== "object") continue;
      const members = scene.objects.filter((o) => o.layerId === layer.id);
      for (let i = members.length - 1; i >= 0; i--) {
        const obj = members[i];
        const sprite = this.sprites.get(obj.id);
        if (sprite?.visible && sprite.getBounds().contains(p.worldX, p.worldY)) {
          return this.pickThroughContainers(obj, scene);
        }
        if (obj.type === "container") {
          const world = worldTransform(obj, this.selectionIndex(scene));
          if (Math.abs(world.x - p.worldX) < 14 && Math.abs(world.y - p.worldY) < 14) return obj;
        }
      }
    }
    return null;
  }

  /**
   * Clicking a child of a container hits the container, so a whole set of
   * pickups moves as one node — unless the container is already selected, in
   * which case the click drills into the child.
   */
  private pickThroughContainers(obj: SceneObject, scene: { objects: SceneObject[] }): SceneObject {
    const index = this.selectionIndex(scene);
    const selected = new Set(this.store.view.selection);
    let node = obj;
    const chain: SceneObject[] = [obj];
    while (node.parentId) {
      const parent = index.get(node.parentId);
      if (!parent) break;
      chain.push(parent);
      node = parent;
    }
    // Deepest already-selected ancestor wins the drill-in.
    for (let i = chain.length - 1; i > 0; i--) {
      if (!selected.has(chain[i].id)) return chain[i];
    }
    return chain[0];
  }

  private hitHandle(p: Phaser.Input.Pointer, points: { x: number; y: number }[]): number {
    const zoom = this.cameras.main.zoom || 1;
    const r = (HANDLE_SIZE + 4) / zoom / 2;
    for (let i = 0; i < points.length; i++) {
      if (Math.abs(points[i].x - p.worldX) <= r && Math.abs(points[i].y - p.worldY) <= r) return i;
    }
    return -1;
  }

  private objectsIn(rect: { x: number; y: number; w: number; h: number }): string[] {
    const scene = this.store.scene!;
    const bounds = new Phaser.Geom.Rectangle(rect.x, rect.y, rect.w, rect.h);
    const out: string[] = [];
    for (const obj of scene.objects) {
      const layer = scene.layers.find((l) => l.id === obj.layerId);
      if (!layer || !layer.visible || layer.locked) continue;
      const sprite = this.sprites.get(obj.id);
      if (!sprite) continue;
      if (Phaser.Geom.Rectangle.Overlaps(bounds, sprite.getBounds())) out.push(obj.id);
    }
    return out;
  }

  private snapWorld(x: number, y: number, excludeId?: string) {
    const scene = this.store.scene!;
    if (!this.snapEnabled()) {
      this.guides = { x: null, y: null };
      return { x: Math.round(x), y: Math.round(y) };
    }
    const boxes: {
      left: number;
      right: number;
      centerX: number;
      top: number;
      bottom: number;
      centerY: number;
    }[] = [];
    const camView = this.cameras.main.worldView;
    for (const obj of scene.objects) {
      if (obj.id === excludeId) continue;
      const sprite = this.sprites.get(obj.id);
      if (!sprite || !sprite.visible) continue;
      const b = sprite.getBounds();
      if (!Phaser.Geom.Rectangle.Overlaps(camView, b)) continue;
      boxes.push({
        left: b.left,
        right: b.right,
        centerX: b.centerX,
        top: b.top,
        bottom: b.bottom,
        centerY: b.centerY,
      });
    }
    const { xs, ys } = edgeCandidates(boxes);
    const result = snapPoint(x, y, {
      xs,
      ys,
      grid: scene.settings.gridSize,
      threshold: SNAP_THRESHOLD_PX,
      zoom: this.cameras.main.zoom || 1,
    });
    this.guides = { x: result.guideX, y: result.guideY };
    this.bridge.send("snapHit", { x: result.guideX, y: result.guideY });
    return { x: Math.round(result.x), y: Math.round(result.y) };
  }
}
