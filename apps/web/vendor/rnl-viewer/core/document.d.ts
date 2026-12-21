// The Document of rnl-view (crates/rnl-view/README.md) as TypeScript declarations, generated from
// its Rust types by ts-rs. Do not edit: after changing the types, run
//   RNL_BLESS=1 cargo test -p rnl-view types
// The Document is plain JSON; these are its shapes, with nothing to load at run time.

/**
 * What a viewer shows of a document, as [`crate::build`] gives it.
 */
export type Document = {
  /**
   * Symbols used by subcircuit instances or defined by subcircuits, once per runtime identity.
   */
  symbols: Array<InspectedSymbol>,
  /**
   * The entry as the frontend named it, for building again.
   */
  path: string,
  /**
   * Its file name, for the title bar.
   */
  name: string,
  /**
   * The format of the main file, "spice" or "spectre"; "rnl" for a package file, checked on its
   * own; or "text" for a file that is not a netlist, such as a Verilog-A model, which is not read.
   */
  dialect: string,
  /**
   * The formats a file can be read with, as `rnl_view::formats` lists them.
   */
  formats: Array<FormatInfo>,
  levels: Array<Level>,
  diagnostics: Array<Diagnostic>,
  /**
   * Why the document could not be interpreted at all, such as an unsupported language version.
   */
  failed: string | null,
  /**
   * The host files: the opened file first, then the files it includes.
   */
  files: Array<SourceFile>,
  /**
   * The instances, nets and drawn usages of every level.
   */
  objects: Array<Object>,
  /**
   * The places in the files that name an object.
   */
  spans: Array<Span>,
  /**
   * The files the core asked for by path and did not get, such as an include or a package
   * file named by `path=` that is not in the workspace: each once, as the provider was asked
   * for it, in the order first asked. A frontend that can read them adds them to the
   * workspace and builds again. The bundled packages are never missing, and neither is a
   * package found by name: that comes only from the provider's package directories (16.2).
   */
  missing: Array<string>,
};

export type InspectedSymbol = {
  name: string,
  origin: string,
  default: boolean,
  file: string | null,
  first_line: number,
  source: string,
  bbox: [number, number, number, number],
  pins: Array<InspectedPin>,
  labels: Array<InspectedLabel>,
  /**
   * Preview in the renderer's pixel coordinates; labels have data-id="symbol-label".
   */
  svg: string,
  scale: number,
};

export type InspectedPin = {
  /**
   * The pin's local names, independently of its display label (`name`).
   */
  names?: Array<string>,
  bus?: boolean,
  at: [number, number],
  terminals: Array<string>,
  name: string | null,
  direction: number | null,
};

export type InspectedLabel = { key: string | null, text: string, at: [number, number] | null };

/**
 * A drawing level. Its SVG and its hits are in pixels with y down; its primitives are in scene
 * units with y up, `scale` pixels each.
 */
export type Level = {
  /**
   * Optional inspection geometry in SVG pixels (y down), independent of display styles.
   */
  currents: Array<CurrentArrow>,
  /**
   * All usages in this drawing scope, including semantic usages without a symbol, then the
   * groups (11.5), as usages of kind "group".
   */
  usages: Array<Usage>,
  /**
   * Terminal names in subcircuit declaration order.
   */
  ports: Array<string>,
  /**
   * The subcircuit's own block symbol, an index into `Document::symbols`.
   */
  symbol: number | null,
  /**
   * The host level drawn, as `Object::level` names it: its index in the document's levels, which
   * the outline's levels follow. In a reading of one file ([`crate::build_file`]), in the
   * outline the result was read from.
   */
  host: number,
  title: string,
  /**
   * "file" or "subckt".
   */
  kind: string,
  /**
   * A subcircuit's definition: file index, the first line of its header and the line of its end
   * (`.ends`, `ends`), or the file's last line when it has none; None for a file level.
   */
  lines: [number, number, number] | null,
  /**
   * The drawing as an SVG document, written from the primitives; absent unless
   * `BuildOptions::svg` asks for it, as it does by default.
   */
  svg?: string,
  /**
   * The drawing as primitives in drawing order (decision 0008); absent unless
   * `BuildOptions::primitives` asks for them.
   */
  primitives?: Array<Primitive>,
  /**
   * Pixels per scene unit in the SVG and the hits: a point (x, y) of a primitive, or of the
   * scene, is at (x·scale, −y·scale) in them.
   */
  scale: number,
  /**
   * Nothing on the level can be drawn: no object has a position yet.
   */
  empty: boolean,
  /**
   * What the level lacks without a solver; see [`crate::level_status`].
   */
  status: string | null,
  /**
   * Whether to solve the level (decision 0008): "fixed", nothing for a solver to decide;
   * "unsolved", something to decide and no record of the solver; "solved", a record of the
   * solver that is up to date; "stale", one whose input or numbering is out of date. Absent
   * unless `BuildOptions::status` asks for it; see `rnl_runtime::previous::solve_status`.
   */
  solve?: string,
  /**
   * What can be clicked on the drawing, in SVG pixels.
   */
  hits: Array<Hit>,
  /**
   * Where a viewer may label each connected part of a net with the net's name, in SVG pixels:
   * each wire of the net with those that touch it as drawn and the pins on them is one part,
   * and so is each pin on the net that no wire reaches; one label per part, of every net drawn
   * on the level (`rnl_runtime::model::LevelView::net_labels`). **Experimental: not promised to
   * stay as it is.**
   */
  net_labels: Array<NetLabel>,
  /**
   * The geometry hints of the level as it is drawn, as `rnl check` prints them
   * ([`crate::hints`]): where wires look joined, run over symbols or texts, leave a pin the
   * wrong way, and the like. Read-only, they never block. Only when
   * [`crate::BuildOptions::hints`] asks for them; left out when there are none.
   * **Experimental: not promised to stay as it is.**
   */
  hints?: Array<LevelHint>,
  /**
   * The subcircuit instances of the level, in netlist order: the hierarchy below it.
   */
  children: Array<Child>,
  /**
   * For a subcircuit, its parameters: their defaults, the values bound to them
   * ([`crate::BuildOptions::bind`]) and the numbers those come to; left out when it has none.
   */
  params?: Array<SubcktParam>,
  /**
   * The constraints of the level after expansion, what a solver takes in. **Experimental: not
   * promised to stay as it is.** Absent unless `BuildOptions::constraints` asks for them, and for
   * a package file, which has no problem; when asked for, every other level has them, with an
   * empty `facts` when it has none.
   */
  constraints?: LevelConstraints,
  /**
   * The objects of the level that are not drawn on it: those that have no position, each with
   * its symbol drawn alone, in the order of the netlist (their number is the one `status`
   * gives).
   */
  unplaced: Array<Unplaced>,
  /**
   * The comment records of the level (2.10), ordered by `time`, then by the text; left out when
   * it has none. They are not part of the drawing: neither `svg` nor `primitives` draws them.
   */
  comments?: Array<Comment>,
};

export type Usage = {
  /**
   * Shared frame and label anchors in SVG pixels; absent when no member is drawn.
   */
  frame: UsageFrame | null,
  object: number,
  /**
   * For a usage attached to pins of one owner: that owner's Document object index.
   * Absent without a unique host; independent of the usage's symbol, coordinates and constraints.
   */
  pin_of?: number,
  /**
   * The enclosing usage's Document object index. Follow this chain for inherited pin attachment.
   */
  parent?: number,
  /**
   * "usage", or "group" for a set marked with GROUP (11.5), whose one role, `members`, holds
   * its members.
   */
  kind: string,
  /**
   * For a group in the tree of groups: the group above it, by its Document
   * object index, as `pin_of`; absent at the top. The tree is that of the solver's rules on the
   * members with a place of their own (`rnl_runtime::group_tree`); the solver's own may leave
   * out a group of fewer than two of the objects it lays out.
   */
  group_parent?: number,
  /**
   * For a group whose `state` is "same": the group it is, by its Document object index.
   */
  same_as?: number,
  /**
   * For a group whose `state` is "left-out" because it crosses a group in the tree: that group;
   * absent for a group left out because it has no members.
   */
  crosses?: number,
  id: string,
  /**
   * Its definition, such as `$GROUND`, or `%dot` for one a level defines; empty for a group.
   */
  definition: string,
  /**
   * Whether the usage itself is a virtual part with its own symbol.
   */
  has_symbol: boolean,
  /**
   * Also includes virtual symbols/wires/annotations created inside the usage.
   */
  has_drawing: boolean,
  file: string | null,
  first_line: number,
  source: string,
  roles: Array<UsageRole>,
  /**
   * "in-effect"; "overridden", a fact its statement writes lost a conflict to one of higher
   * priority (8.5); "disabled", its priority, or that of the usage it is made in, is
   * "disabled" (14.8). A group is "in-effect" or "disabled" (11.5), or
   * "same", its members are those of another group (`same_as`), or "left-out", it crosses a
   * group in the tree (`crosses`) or has no member with a place of its own. As `MemberOf::state`; an application that failed makes no
   * usage and has no row.
   */
  state: string,
  /**
   * Why it was overridden, or for a group why it is "same" or "left-out".
   */
  reason: string | null,
};

export type UsageRole = {
  name: string,
  /**
   * References as written by the runtime, including unavailable members.
   */
  members: Array<string>,
  objects: Array<number>,
  /**
   * The points among its members, which are not objects: a named point by its name, one written as a position by it,
   * as `members` writes them; absent when it has none. Two usages that frame the same objects at other points are not
   * the same.
   */
  points?: Array<string>,
  /**
   * SVG groups to keep at full opacity while focusing this role.
   */
  groups: Array<string>,
  /**
   * Visible extent in SVG pixels, y down; absent when no member can be displayed.
   */
  bounds: [number, number, number, number] | null,
};

export type UsageFrame = {
  bounds: [number, number, number, number],
  title: [number, number],
  title_width: number,
  role_widths: Array<number>,
  /**
   * Role anchors in declaration order; absent for roles with no visible geometry.
   */
  roles: Array<[number, number] | null>,
  /**
   * A virtual symbol's roles refer to its local connections.
   */
  local: boolean,
};

export type CurrentArrow = {
  terminal: string,
  direction: string,
  pin: [number, number],
  /**
   * Tail, tip and the two arrowhead corners, in SVG pixels with y down.
   */
  points: [[number, number], [number, number], [number, number], [number, number]],
};

/**
 * Something on a drawing that stands for objects.
 */
export type Hit = {
  /**
   * For a pin hit, its independent object index in Document.objects.
   */
  pin?: number,
  /**
   * "box": a symbol, given by its top-left and bottom-right corners; "pin": a pin, one point;
   * "wire": a wire, its vertices; "flyline": a flyline, its two ends, which stands for its
   * nets as a wire does, there only when the flylines are drawn; "label": a label of an
   * object, given by its top-left and bottom-right corners, which stands for what that object
   * stands for: for a terminal, the nets of its pin, as the pin does; and for nothing when it
   * is not an instance, a bundle, a usage, a wire, a net or a terminal drawn at a pin with a
   * net.
   */
  kind: string,
  /**
   * In SVG pixels, y down.
   */
  points: Array<[number, number]>,
  /**
   * For a "box", the registration point of the symbol it is drawn with, where the object is placed,
   * in the same pixels; absent on the others. An object with no position has no hit. **Experimental:
   * not promised to stay as it is.**
   */
  origin?: [number, number],
  /**
   * The objects it stands for: an instance (several for a bundle), a usage followed by its
   * associated net, or nets. The first object is what clicking the hit selects. A usage's
   * label keeps its net first, so clicking a net label continues to select the net.
   */
  objects: Array<number>,
  /**
   * The `data-id` of the SVG groups that draw it, and the owner of its primitives.
   * Repeated text ids are disambiguated for the page, so each label has its own groups.
   */
  id: string | null,
  /**
   * The name a netlist gives a usage, such as a ground or a port, for the box of one that has a
   * name (`%gnd1`: "gnd1"); a viewer names an instance or a net by `objects`. Absent for the
   * others, the usages that are not named among them.
   */
  name?: string,
};

/**
 * Where a viewer may label one connected part of a net with its name ([`Level::net_labels`]).
 */
export type NetLabel = {
  /**
   * The net, as `Object` numbers it.
   */
  net: number,
  /**
   * In SVG pixels, y down: of the middles of the part's segments as drawn and of its pins, the
   * one nearest the centre of its vertices and pins.
   */
  at: [number, number],
};

/**
 * A geometry hint of a level ([`Level::hints`]).
 */
export type LevelHint = {
  /**
   * What it is about, such as "looks-joined" or "wire-over-symbol" ([`crate::hints::Kind`]):
   * its short name in the toolkit's list of diagnostics.
   */
  kind: string,
  /**
   * Its number in that list, such as "RNL7003".
   */
  code: string,
  /**
   * "warning" or "hint".
   */
  severity: string,
  message: string,
  /**
   * The file of the record that draws or places the first thing it names, or of the level, as
   * [`Diagnostic::file`] shows it.
   */
  file: string,
  /**
   * The index of the file in `Document::files`, when it is one of them.
   */
  file_index: number | null,
  line: number,
};

/**
 * A comment record of a level ([`Level::comments`], 2.10).
 */
export type Comment = {
  /**
   * True when marks, points or parameters were omitted. Do not replace the body from this projection.
   */
  incomplete?: boolean,
  /**
   * The named comment layer; absent on the default layer.
   */
  layer?: string,
  /**
   * The subcircuit scope as written, if any.
   */
  scope?: string,
  /**
   * Last change time as written.
   */
  modified?: string,
  /**
   * Absolute mark bounds [min x, min y, max x, max y] in scene units, y up, when drawable.
   */
  bounds?: [number, number, number, number],
  id: string | null,
  /**
   * The `id` of the comment it answers.
   */
  reply: string | null,
  by: string | null,
  /**
   * An ISO 8601 time in UTC, as written.
   */
  time: string | null,
  /**
   * `status="resolved"`; otherwise the comment is open.
   */
  resolved: boolean,
  /**
   * Its words, with a line break where `text` writes `\\`.
   */
  text: string,
  /**
   * What it is about, as `anchor` writes it; null for the level.
   */
  anchor: string | null,
  /**
   * What the anchor names in the level, as the runtime's model names it: an object such as
   * `#M1` or `%dp1`, a terminal such as `#M1:2`, a point or a net such as `&vout`; null when
   * there is no anchor or it is not found.
   */
  target: string | null,
  /**
   * In scene units, y up: where the offsets of the marks start, where the anchor is drawn, or
   * `[0, 0]` for a net and for the level; null when the marks are not drawn, the anchor not
   * found or without a position.
   */
  origin: [number, number] | null,
  /**
   * The marks of its body, in the order written.
   */
  marks: Array<CommentMark>,
  /**
   * The file of the record as shown, and its index in `Document::files` when it is one.
   */
  file: string,
  file_index: number | null,
  line: number,
};

/**
 * A mark in the body of a comment: a graphic at literal coordinates (2.10).
 */
export type CommentMark = {
  /**
   * "TEXT", "LINE", "RECTANGLE", "CIRCLE", "ELLIPSE", "ARC" or "BEZIER".
   */
  kind: string,
  /**
   * Its points as written, in scene units: offsets from the comment's `origin`.
   */
  points: Array<[number, number]>,
  /**
   * TEXT's text, as written.
   */
  text: string | null,
  /**
   * Its parameters as written, by name, in scene units where they are lengths: `width`,
   * `fill`, `halign`, the style properties and the like.
   */
  params: Record<string, string | number | boolean | Array<unknown>>,
};

/**
 * A subcircuit instance, as a branch of the hierarchy.
 */
export type Child = {
  /**
   * The symbol this instance actually uses in its parent, including parent overrides.
   */
  symbol: number | null,
  instance: string,
  /**
   * The subcircuit it instantiates, as written.
   */
  master: string,
  /**
   * The level that draws the subcircuit, an index into `Document::levels`; None when the
   * netlist does not define it, and in a reading of one file ([`crate::build_file`]) when
   * another file defines it.
   */
  level: number | null,
  /**
   * In a reading of one file ([`crate::build_file`]), the level that defines the subcircuit, by
   * its index in the document's levels as `Level::host` and the outline's levels give it, in the
   * outline the result was read from; left out otherwise, and when the netlist does not define
   * it.
   */
  host?: number,
  /**
   * When the netlist does not define it and Auto Include found it defined more than once in
   * the Library, so included none, those definitions, in the Library's order, for a viewer to
   * offer when the instance is entered; left out otherwise.
   */
  candidates?: Array<AutoIncludeCandidate>,
  /**
   * The parameters the instance writes, each with the number it comes to in the level the
   * instance is in; left out when it writes none.
   */
  params?: Array<ParamValue>,
  /**
   * When the netlist defines the subcircuit: its parameters for this instance, those the
   * instance writes and the defaults of the others, with the numbers they come to; left out
   * when it has none.
   */
  effective?: Array<SubcktParam>,
  /**
   * When its name is bound to a subcircuit of another file, a library read in place
   * ([`rnl_runtime::Options::bindings`]): that file and that subcircuit; left out otherwise.
   * Its ports are those of the subcircuit, and `level` is None.
   */
  bound?: BoundTo,
};

/**
 * A definition of a subcircuit in the Library that Auto Include could include.
 */
export type AutoIncludeCandidate = {
  /**
   * The Library file that would be included for it, as the Library names it: the file that
   * defines it, or a file that includes that one.
   */
  path: string,
  /**
   * The file that defines it, as the Library names it.
   */
  file: string,
  /**
   * That file as shown to the user.
   */
  source: string,
  /**
   * The line of the definition, from 1.
   */
  line: number,
};

/**
 * The subcircuit of another file that an instance's name is bound to ([`Child::bound`]).
 */
export type BoundTo = {
  /**
   * The file that defines it, as the binding names it.
   */
  entry: string,
  /**
   * The subcircuit, as the binding names it.
   */
  definition: string,
};

/**
 * A parameter of a subcircuit: its default, the value it has here, and the number that comes to.
 */
export type SubcktParam = {
  name: string,
  /**
   * The default its definition writes; none when it writes none.
   */
  default: string | null,
  /**
   * The value it has, as written: the one bound, the one the instance gives, or the default.
   */
  value: string | null,
  /**
   * That value evaluated; none when it cannot be.
   */
  number: number | null,
  /**
   * Where the value comes from: "bound" ([`Bind`]), "instance", "default", or "unset" when it
   * has none.
   */
  from: string,
};

/**
 * A parameter an instance writes, and the number it comes to where the instance is.
 */
export type ParamValue = { name: string, value: string, number: number | null };

/**
 * The constraints of a level after expansion, what a solver takes in. **Experimental: not promised
 * to stay as it is.** Facts with priority `"disabled"` and those that failed as they were read are
 * not here: a usage turned off is in `Level.usages[]` with its `state`, and what failed is in
 * `Document.diagnostics` and `SourceFile.failed`.
 */
export type LevelConstraints = {
  /**
   * The digest of the solver's input, the first part of the `sig2` hash (17). A solve's
   * `report.levels[].input` being the same says that `report.levels[].facts[k]` is `facts[k]`.
   */
  input: string,
  /**
   * The objects that `facts`, `routes` and `groups` refer to by index.
   */
  objects: Array<ConstraintObject>,
  /**
   * The facts in the order of 8.5: the index of each is its rank.
   */
  facts: Array<Constraint>,
  /**
   * The usages made in the level, which `Constraint.chain` and `ConstraintUsage.parent` refer to
   * by index.
   */
  usages: Array<ConstraintUsage>,
  /**
   * The nets to draw as wires (13.7).
   */
  routes: Array<ConstraintRoute>,
  /**
   * The sets given GROUP that are in effect (11.5).
   */
  groups: Array<ConstraintGroup>,
  /**
   * The literal settings, by key: every value, and a key given in more than one place
   * repeats, its values in the order of 14.10. A solver takes per key the last value it
   * accepts. Absent when none were written.
   */
  solver_config?: Array<SolverSettingView>,
};

/**
 * An RNL literal supplied to the solver. The core does not impose solver key/type policy.
 */
export type SolverLiteral = number | string | boolean | Array<SolverLiteral>;

/**
 * One value of a setting, retaining the source for diagnostics (14.10).
 */
export type SolverSettingView = { key: string, value: SolverLiteral, source: ConstraintSource | null, package: string };

/**
 * An object as the constraints refer to it, and where the Document has it.
 */
export type ConstraintObject = {
  /**
   * "instance", "bundle", "usage", "point" or "text".
   */
  kind: string,
  /**
   * As diagnostics show it.
   */
  label: string,
  /**
   * How the level's own text refers to it.
   */
  reference: ConstraintReference,
  /**
   * Made by a rule (10.5), alone or as part of a generated usage.
   */
  generated: boolean,
  /**
   * Its id in the Document's reading, as `Usage.id`: `#M1`, `%g0`, or for one without a name
   * where it was made, `@file:line:col`. None when nothing there is known to be this object.
   */
  id: string | null,
  /**
   * What it is in `Document.objects`: an instance, the instances of a bundle, or a usage; empty
   * for a point, a text, and an object without an id.
   */
  objects: Array<number>,
  /**
   * Where each pin of its symbol is drawn, by `ConstraintPoint::Pin.pin`, in SVG pixels with y
   * down, as `Hit.points`, with or without a net on it. Empty when it has no position or no
   * symbol, so that it is not drawn.
   */
  pins: Array<[number, number]>,
};

/**
 * How the level's own text refers to something: what it writes, a usage made by a rule and the
 * path through it, a number (5.9), or nothing.
 */
export type ConstraintReference =
  | string
  | { generated_by: number, path: string }
  | { number: number, path: string }
  | { generated_by: number, number: number, path: string }
  | null;

/**
 * A point that a fact relates: the origin of an object, the pin of one of its terminals, or the
 * centre of a set. `origin` and `object` are indexes in `LevelConstraints.objects`.
 */
export type ConstraintPoint =
  | { origin: number }
  | { object: number, pin: number, terminal: string }
  | { object: number, pin: number, reference: ConstraintReference }
  | { centre: Array<ConstraintPoint> };

/**
 * A pin with its local direction, transformed by its owner's orientation.
 */
export type ConstraintDirectedPin = { object: number, pin: number, direction: number };

/**
 * What a fact says, by its kind. Objects are indexes in `LevelConstraints.objects`.
 */
export type ConstraintKind =
  | { "kind": "PLACE-x", at: ConstraintPoint, value: number }
  | { "kind": "PLACE-y", at: ConstraintPoint, value: number }
  | { "kind": "POINT-x", point: number, value: number }
  | { "kind": "POINT-y", point: number, value: number }
  | { "kind": "TEXT-dx", text: number, from: ConstraintPoint, value: number }
  | { "kind": "TEXT-dy", text: number, from: ConstraintPoint, value: number }
  | { "kind": "ORIENT", object: number, code: string }
  | { "kind": "PIN-ORIENT", pin: ConstraintDirectedPin, codes: Array<string> }
  | { "kind": "PIN-ORIENT-RELATION", from: ConstraintDirectedPin, to: ConstraintDirectedPin, relations: Array<string> }
  | { "kind": "ALIGN", axis: string, members: Array<ConstraintPoint> }
  | { "kind": "TABLE", axis: string, rows: ConstraintTableCell }
  | { "kind": "ORDER", axis: string, sense: string, members: Array<ConstraintPoint> }
  | { "kind": "DISTRIBUTE", axis: string, sense: string, members: Array<ConstraintPoint> }
  | { "kind": "DISTANCE", axis: string, sense: string, min: number | null, max: number | null, from: Array<ConstraintPoint>, to: Array<ConstraintPoint> }
  | { "kind": "ORIENT-RELATION", relation: string, from: Array<number>, to: Array<number> };

/**
 * A cell or nested list of a TABLE constraint (14.11).
 */
export type ConstraintTableCell = { "point": ConstraintPoint } | { "list": Array<ConstraintTableCell> };

/**
 * A constraint after expansion, as `rnl problem` prints it in `facts`, with `what`.
 */
export type Constraint = {
  /**
   * The effective priority (14.8).
   */
  priority: string,
  /**
   * As diagnostics show it, such as `%c1` or `the x of #M1 = 3`.
   */
  label: string,
  /**
   * What it says, in one line, such as `ALIGN x {#M1 #M2}`.
   */
  what: string,
  /**
   * For a constraint with a handle: how to refer to it.
   */
  reference?: ConstraintReference,
  /**
   * Where the statement is written; none for the coordinates of a point.
   */
  source: ConstraintSource | null,
  /**
   * The usages whose expansion made it, outermost first, by index in `LevelConstraints.usages`.
   */
  chain: Array<number>,
} & ({ "kind": "PLACE-x", at: ConstraintPoint, value: number } | { "kind": "PLACE-y", at: ConstraintPoint, value: number } | { "kind": "POINT-x", point: number, value: number } | { "kind": "POINT-y", point: number, value: number } | { "kind": "TEXT-dx", text: number, from: ConstraintPoint, value: number } | { "kind": "TEXT-dy", text: number, from: ConstraintPoint, value: number } | { "kind": "ORIENT", object: number, code: string } | { "kind": "PIN-ORIENT", pin: ConstraintDirectedPin, codes: Array<string> } | { "kind": "PIN-ORIENT-RELATION", from: ConstraintDirectedPin, to: ConstraintDirectedPin, relations: Array<string> } | { "kind": "ALIGN", axis: string, members: Array<ConstraintPoint> } | { "kind": "TABLE", axis: string, rows: ConstraintTableCell } | { "kind": "ORDER", axis: string, sense: string, members: Array<ConstraintPoint> } | { "kind": "DISTRIBUTE", axis: string, sense: string, members: Array<ConstraintPoint> } | { "kind": "DISTANCE", axis: string, sense: string, min: number | null, max: number | null, from: Array<ConstraintPoint>, to: Array<ConstraintPoint> } | { "kind": "ORIENT-RELATION", relation: string, from: Array<number>, to: Array<number> });

/**
 * A place in a file, as `Document.files[].path` names the file.
 */
export type ConstraintSource = { file: string, line: number, col: number };

/**
 * A usage that a constraint may come from.
 */
export type ConstraintUsage = {
  /**
   * The definition, such as `$GND_STUB`.
   */
  definition: string,
  label: string,
  reference: ConstraintReference,
  /**
   * Made by a rule (10.5), alone or in the expansion of a generated usage.
   */
  generated: boolean,
  /**
   * The usage whose expansion made it, by index in `LevelConstraints.usages`.
   */
  parent: number | null,
  /**
   * It in `Document.objects`, as `Level.usages[].object`, with or without a symbol. None when
   * nothing in the Document's reading is known to be this usage.
   */
  object: number | null,
};

/**
 * A net to draw as wires (13.7).
 */
export type ConstraintRoute = {
  net: string,
  /**
   * An independent resolved tree; equal net names do not imply one tree (0.4, 13.7).
   */
  tree?: boolean,
  /**
   * A hint for the solver, with the values of WIRE.
   */
  mode: string,
  /**
   * The pins to join.
   */
  pins: Array<ConstraintPoint>,
};

/**
 * A set given GROUP (11.5).
 */
export type ConstraintGroup = {
  /**
   * Whole grid-unit addition to the solver's default spacing (11.5).
   */
  spacing_x?: number,
  /**
   * Whole grid-unit addition to the solver's default spacing (11.5).
   */
  spacing_y?: number,
  label: string,
  /**
   * Indexes in `LevelConstraints.objects`, nested sets followed down.
   */
  members: Array<number>,
};

/**
 * An object of a level that has no position yet, so it is not drawn there: an instance, a bundle
 * of instances or a usage such as a ground symbol, left to a solver. A viewer lists them, each
 * with its symbol drawn alone and the nets at its terminals.
 */
export type Unplaced = {
  /**
   * "instance", "bundle" or "usage".
   */
  kind: string,
  /**
   * An instance's name; for a bundle or a usage, the label the diagnostics give it, such as
   * "a usage of $GND".
   */
  name: string,
  /**
   * The name of the symbol it is drawn with.
   */
  symbol: string,
  /**
   * The instances it stands for, indexes into `Document::objects`: one for an instance, its
   * members for a bundle, none for a usage. A viewer shows the first one's statement.
   */
  objects: Array<number>,
  /**
   * The symbol alone at the origin, as it would be drawn on the level with its orientation,
   * and the name of the net at each of its pins beside the pin, as an SVG document; absent
   * unless `BuildOptions::svg` asks for it, and absent from a Document built with
   * [`crate::build_drawn`], whose [`Drawings`] give it on request.
   */
  svg?: string,
  /**
   * The same drawing as primitives in scene units, as `Level::primitives` has them; absent
   * unless `BuildOptions::primitives` asks for them, and from a Document of `build_drawn`.
   */
  primitives?: Array<Primitive>,
};

/**
 * The drawing of one object of [`Level::unplaced`], as [`Drawings::unplaced`] gives it: what
 * `Unplaced::svg` and `Unplaced::primitives` hold when the Document carries them.
 */
export type UnplacedDrawing = { svg?: string, primitives?: Array<Primitive> };

export type SourceFile = {
  /**
   * Explicit include directives and the files the host resolver actually loaded.
   */
  includes: Array<SourceInclude>,
  /**
   * Physical lines containing free text in active, syntactically valid RNL members (1-based).
   */
  semantics: Array<number>,
  /**
   * The file as the runtime knows it: relative to the opened file's directory when it is in it
   * or below, otherwise as the provider names it. With a rooted or absolute entry, the entry's
   * directory joined with this path (`rnl_runtime::source::join`) is the file in the
   * workspace. With a relative entry in a directory, a file outside that directory keeps a
   * relative name, which can be that of a file inside it; the Document then holds only one of
   * the two.
   */
  path: string,
  /**
   * The file as shown: relative to the opened file's directory when it is inside it.
   */
  name: string,
  /**
   * The format the file was read with, a name of `Document::formats`: "rnl" for a package file
   * checked on its own, and for one a netlist includes, which is not read; "text" for a file that
   * is not a netlist, such as a Verilog-A model: its text, not read.
   */
  format: string | null,
  /**
   * The format the file is read with when none is set for it, as a frontend shows its
   * automatic choice.
   */
  default_format: string | null,
  text: string,
  /**
   * Where each record is: first line, first column, last line, last column (1-based, inclusive).
   */
  records: Array<[number, number, number, number]>,
  /**
   * The statements, or parts of them, that do not take effect: first line, first column, last
   * line, last column, and 0 when they failed or 1 when a conflict overrode them (7.5).
   */
  failed: Array<[number, number, number, number, number]>,
};

export type SourceInclude = {
  line: number,
  /**
   * Index in Document.files.
   */
  file: number,
};

/**
 * A format a file can be read with, as `formats` lists them.
 */
export type FormatInfo = {
  /**
   * Its name, as settings and requests give it, such as "spice".
   */
  name: string,
  /**
   * Its name as shown, such as "SPICE".
   */
  title: string,
  /**
   * The suffixes of the files it reads when none is set, lower case and without the dot.
   */
  extensions: Array<string>,
  /**
   * The format of a file that no other format claims: exactly one has it.
   */
  fallback: boolean,
  /**
   * The suffixes of the files of this format that a frontend lists, lower case and without the dot, in the
   * order it lists them: in its file dialogs, for files dropped on it, in a folder it includes and in a
   * PATH folder. They are not how a file's format is found ([`detect_format`]): SPICE reads a file of any
   * suffix. [`listed_suffixes`] gives those of all formats.
   */
  listed: Array<string>,
  /**
   * Those of `listed` whose files are netlists opened on their own, which a frontend offers first as the
   * file to open; the others, such as `inc` and `rnl`, are mostly included or used by a netlist.
   */
  entries: Array<string>,
};

export type Object = {
  /**
   * The data of an independent pin. Absent for other object kinds.
   */
  pin?: PinObject,
  /**
   * "instance", "net", "usage", "group" (a set marked with GROUP), or "bundle" for a pin host, or "pin".
   */
  kind: string,
  /**
   * An instance or net's name, or a usage's or group's editor identity (`%gnd1` when named).
   */
  name: string,
  /**
   * The host level it belongs to, and that level's title.
   */
  level: number,
  level_title: string,
  /**
   * An instance's statement: file index, first and last line.
   */
  lines: [number, number, number] | null,
  /**
   * For a subcircuit instance, the level that draws its subcircuit, an index into
   * `Document::levels`.
   */
  opens: number | null,
  /**
   * The usages it is a member of in its level, each with the roles it fills: those of its
   * terminals too for an instance, and those a failed application names, with their state. In
   * the order of the level's usages, then of the failed applications.
   */
  usages: Array<MemberOf>,
};

export type PinObject = {
  /**
   * The instance, bundle or usage, as an index in Document.objects.
   */
  owner: number,
  /**
   * Zero-based physical index in that object's assigned symbol.
   */
  index: number,
  names: Array<string>,
  bus: boolean,
  /**
   * A source expression for this exact pin; null when none is available.
   */
  reference: string | null,
  /**
   * Scene coordinates, y up; null when the owner is not positioned.
   */
  at: [number, number] | null,
  /**
   * Symbol-local coordinates, before orientation and translation.
   */
  local_at: [number, number],
  /**
   * Exit direction in scene degrees, independent of whether the position is known.
   */
  dir: number | null,
  /**
   * Level-local net ids, as the snapshot writes them.
   */
  nets: Array<string>,
};

/**
 * A usage an object is a member of, in the object's level ([`super::Object::usages`]), or a group.
 * The usage's or group's own entry in `Document::objects` lists those it is a member of in turn:
 * the chain upward.
 */
export type MemberOf = {
  /**
   * The usage or group, an index into `Document::objects`; none for an application that failed,
   * which made no usage.
   */
  usage: number | null,
  /**
   * "usage", or "group", a set marked with GROUP (11.5).
   */
  kind: string,
  /**
   * Its id: `%dp1`, or for one without a name of its own, where the statement that made it is,
   * `@file:line:col`; for a group, where GROUP is.
   */
  id: string,
  /**
   * Its definition, such as `$DIFFERENTIAL_PAIR`, or `%dot` for one a level defines; empty for a
   * group, and when a failed statement names none.
   */
  definition: string,
  /**
   * The roles the object fills in it, in the order of the definition. For a group, `members`, a
   * set role; none when the object is a group within this one, the group above it in the tree
   * of groups (11.5).
   */
  roles: Array<RoleOf>,
  /**
   * Where the statement that applies the definition is: its file, as `Usage::file` names it,
   * and its first line.
   */
  file: string | null,
  line: number,
  /**
   * Where the usage comes from: "written", a statement of the document's records; "solver", a
   * record a solver wrote back (`type="generated"`, 2.8); "rule", a rule of a package or of the
   * document (10.5), which `rule` names; "body", the body of the definition that the usage
   * `made_in` applies (9.4).
   */
  source: string,
  /**
   * For a usage a rule made: the rule's package, empty for the document's own, and where the
   * rule is written.
   */
  rule: RuleAt | null,
  /**
   * For a usage the body of a definition made: the usage whose definition it is, by id.
   */
  made_in: string | null,
  /**
   * "in-effect"; "failed", the application failed and made no usage (7.2); "overridden", a fact
   * its statement writes lost a conflict to one of higher priority (8.5); "disabled", its
   * priority, or that of the usage it is made in, is "disabled" (14.8), and its facts are left
   * out. A group is "in-effect", "disabled", "same" or "left-out" (11.5), as `Usage::state`
   * says.
   */
  state: string,
  /**
   * Why it failed or was overridden: the message of the diagnostic.
   */
  reason: string | null,
};

/**
 * A role an object fills in a usage.
 */
export type RoleOf = {
  /**
   * The role, such as `in_p`.
   */
  role: string,
  /**
   * The role is a set role (9.4), and the object one of its members.
   */
  set: boolean,
  /**
   * How the role names the object, as the snapshot writes ids: `#M1`, `#M5:1` for a terminal of
   * an instance by its number, `&vdd`, `%dp1`, `%g1:p` for a terminal of a usage.
   */
  member: string,
  /**
   * For a terminal: its name, such as `d`, when it has one; its number otherwise.
   */
  terminal: string | null,
};

/**
 * Where a rule is written.
 */
export type RuleAt = { package: string, file: string, line: number };

export type Span = {
  object: number,
  file: number,
  line: number,
  /**
   * 1-based, in characters.
   */
  col: number,
  len: number,
  /**
   * "name": an instance's name in its statement; "node": a net in an instance's statement;
   * "port": a net in a subcircuit's header; "ref": a reference in a record.
   */
  kind: string,
};

export type Diagnostic = {
  /**
   * "error", "violation", "warning" or "hint", in that rank (7.6).
   */
  severity: string,
  /**
   * Its kind's number in the toolkit's list of diagnostics, such as "RNL3120".
   */
  code: string,
  /**
   * Its kind's short name, such as "param-wrong-type".
   */
  name: string,
  /**
   * The file as shown: relative to the opened file's directory when it is inside it.
   */
  file: string,
  /**
   * The file as the runtime knows it.
   */
  full_path: string,
  /**
   * The index of the file in `Document::files`, when it is one of them.
   */
  file_index: number | null,
  line: number,
  /**
   * 0 when the diagnostic is about the whole line.
   */
  col: number,
  message: string,
  /**
   * Expansion, rule or package history, such as "applying $GND_STUB (a.sp:12:3)".
   */
  origin: string,
  /**
   * The upstream cause, as "file:line:col: message".
   */
  cause: string | null,
};

/**
 * What reading a document gives before any RNL is interpreted, as [`crate::outline`] gives it:
 * its files, its levels and which subcircuits each calls, the language version and the packages
 * each file's header record declares, and the diagnostics of reading the netlist.
 */
export type Outline = {
  /**
   * The entry as the frontend named it.
   */
  path: string,
  /**
   * Its file name.
   */
  name: string,
  /**
   * The format of the main file, as [`crate::Document::dialect`] names it.
   */
  dialect: string,
  /**
   * The host files, in the order of [`crate::Document::files`]: the opened file first, then the
   * files it includes.
   */
  files: Array<OutlineFile>,
  /**
   * Every level of the netlist, in the order of the host levels: the index of a level here is
   * the host level that [`crate::Level::host`] and [`crate::Object::level`] name.
   */
  levels: Array<OutlineLevel>,
  /**
   * Included file levels whose comments can splice into an enclosing circuit, each as an
   * index into the host levels. A newly contributing file can invalidate a cached reading.
   */
  spliced_comments?: Array<number>,
  /**
   * The subcircuits that no instance of the netlist calls, the roots of its tree, as indices
   * into `levels`, in the order of the levels. A Verilog-A module is not one.
   */
  roots: Array<number>,
  /**
   * The global nets the netlist declares (`.global`, Spectre's `global`), `0` aside, each by
   * the key its names compare by, in sorted order. A global net is global in every level,
   * whichever file declares it.
   */
  globals: Array<string>,
  /**
   * The diagnostics of reading the netlist: of the host readers, such as an include that is not
   * found, and of the language versions of the files. Those of interpreting the RNL are not
   * among them.
   */
  diagnostics: Array<Diagnostic>,
  /**
   * The files the core asked for and did not get, as [`crate::Document::missing`]: a frontend
   * that can read them adds them and asks again. Among them are the package files that records
   * name by `path=`, read as the reading reads them, so that the reading that follows has them.
   */
  missing: Array<string>,
};

/**
 * A host file of an [`Outline`].
 */
export type OutlineFile = {
  /**
   * The file as the runtime knows it, as [`crate::SourceFile::path`].
   */
  path: string,
  /**
   * The file as shown, as [`crate::SourceFile::name`].
   */
  name: string,
  /**
   * The format the file was read with, as [`crate::SourceFile::format`].
   */
  format: string | null,
  /**
   * The format it is read with when none is set for it.
   */
  default_format: string | null,
  /**
   * Its include directives and the files they loaded, as [`crate::SourceFile::includes`].
   */
  includes: Array<SourceInclude>,
  /**
   * Its levels, as indices into [`Outline::levels`], in order: its file level, or one for each
   * time the netlist reads it, then its subcircuits.
   */
  levels: Array<number>,
  /**
   * The hash of its text: the first 16 hexadecimal digits of the SHA-256 of its UTF-8 bytes.
   */
  text_hash: string,
  /**
   * The hash of its records, the header record among them, in the order of the file: of their
   * texts as the runtime reads them, each ended by a line feed, as `text_hash` is made. A
   * change of the file's netlist alone leaves it as it is.
   */
  records_hash: string,
  /**
   * How many records it holds besides its header records (`type="header"`, 2.8), each once,
   * though the netlist reads the file more than once: 0 for a file whose RNL is a header
   * record alone, or that has none.
   */
  records: number,
};

/**
 * A level of an [`Outline`]: a reading of a file, or a subcircuit.
 */
export type OutlineLevel = {
  /**
   * "file", "subckt", or "module" for a module of a Verilog-A file.
   */
  kind: string,
  /**
   * The subcircuit's name, or the name of the file of a file level.
   */
  title: string,
  /**
   * The file it is written in, an index into [`Outline::files`]; None when it is not one of them.
   */
  file: number | null,
  /**
   * The first line of its definition, and the line of its end, as [`crate::Level::lines`]
   * gives them; None for a file level.
   */
  lines: [number, number] | null,
  /**
   * The level it is written in, an index into [`Outline::levels`]: for a subcircuit, the level
   * whose text holds its definition; for an included file, the level that includes it. None
   * for the main file.
   */
  parent: number | null,
  /**
   * Whether it is a circuit, one with instances and nets of its own: the main file and the
   * subcircuits (6.1).
   */
  circuit: boolean,
  /**
   * Its terminals, in the order its definition writes them.
   */
  ports: Array<string>,
  /**
   * How many instances it has; for a module of Verilog-A, the instances of modules it writes.
   */
  instances: number,
  /**
   * The subcircuits its instances call, one for each name, in the order first called; for a
   * module of Verilog-A, the modules its instances name (2.9), though it has no circuit.
   */
  calls: Array<OutlineCall>,
  /**
   * For a file level, the language version its text is read in: the one its header record
   * declares, or the one of the file that includes it, or the tool's default (16.1).
   */
  version: string | null,
  /**
   * For a file level, the packages its header record uses, by name, in the order written
   * (16.2); which version of each is used, the interpretation says.
   */
  packages: Array<string>,
};

/**
 * The instances of a level that call one subcircuit name.
 */
export type OutlineCall = {
  /**
   * The name as the first of them writes it.
   */
  master: string,
  /**
   * The level that defines it, an index into [`Outline::levels`]; None when the netlist does
   * not define it, such as a device of a PDK.
   */
  level: number | null,
  /**
   * How many instances call it.
   */
  count: number,
  /**
   * When the netlist defines it, the names of the instances that call it, in the order of the
   * netlist; left out otherwise.
   */
  instances?: Array<string>,
  /**
   * The line of each of `instances`, in the same order, counted from 1 as `lines` of
   * [`OutlineLevel`] counts them, in the file of the level; left out with them.
   */
  lines?: Array<number>,
};

/**
 * The reading of one file of a document in the context of its entry ([`crate::build_file`]): the
 * Document of the file's levels, with the subcircuits they instantiate and what it depends on.
 * Its `levels` are the file's, each with its `host` as the outline numbers the levels; its `files`
 * are all the files of the document, in the order of the outline's, but only the file read has its
 * text, records and failed statements; its objects and spans are those of the file's levels,
 * numbered for this result alone; its diagnostics are those of the file's levels, and those of
 * reading the document that are about the file or the files it depends on ([`FileInputs`]).
 *
 * The indices of levels in it, `Level::host`, `Child::host` and [`FileChild::host`], and of files,
 * `files` and the diagnostics' `file_index`, are those of the outline of the document the result
 * was read from. Another file that gains or loses a subcircuit or an include moves them in the
 * outline without changing the result: a frontend that keeps a result finds its levels again by
 * their order among the file's levels, or by their file and title, and its files by their paths.
 */
export type FileResult = {
  /**
   * The file read, as the document names it (`SourceFile::path`).
   */
  file: string,
  /**
   * The subcircuits the file's levels instantiate, each name once, in the order first
   * instantiated.
   */
  children: Array<FileChild>,
  /**
   * What the result depends on.
   */
  inputs: FileInputs,
  /**
   * Symbols used by subcircuit instances or defined by subcircuits, once per runtime identity.
   */
  symbols: Array<InspectedSymbol>,
  /**
   * The entry as the frontend named it, for building again.
   */
  path: string,
  /**
   * Its file name, for the title bar.
   */
  name: string,
  /**
   * The format of the main file, "spice" or "spectre"; "rnl" for a package file, checked on its
   * own; or "text" for a file that is not a netlist, such as a Verilog-A model, which is not read.
   */
  dialect: string,
  /**
   * The formats a file can be read with, as `rnl_view::formats` lists them.
   */
  formats: Array<FormatInfo>,
  levels: Array<Level>,
  diagnostics: Array<Diagnostic>,
  /**
   * Why the document could not be interpreted at all, such as an unsupported language version.
   */
  failed: string | null,
  /**
   * The host files: the opened file first, then the files it includes.
   */
  files: Array<SourceFile>,
  /**
   * The instances, nets and drawn usages of every level.
   */
  objects: Array<Object>,
  /**
   * The places in the files that name an object.
   */
  spans: Array<Span>,
  /**
   * The files the core asked for by path and did not get, such as an include or a package
   * file named by `path=` that is not in the workspace: each once, as the provider was asked
   * for it, in the order first asked. A frontend that can read them adds them to the
   * workspace and builds again. The bundled packages are never missing, and neither is a
   * package found by name: that comes only from the provider's package directories (16.2).
   */
  missing: Array<string>,
};

/**
 * A subcircuit that a file's levels instantiate.
 */
export type FileChild = {
  /**
   * Its name, as the first instance writes it.
   */
  master: string,
  /**
   * The level that defines it, by its index in the document's levels, as `Level::host` and the
   * outline's levels give it, in the outline the result was read from; None when nothing defines
   * it. When the file defines the name more than once, the last.
   */
  host: number | null,
  /**
   * The file that defines it, as the document names it; None when nothing defines it.
   */
  file: string | null,
  /**
   * The title of the level that defines it; None when nothing defines it.
   */
  title: string | null,
  /**
   * When nothing defines it and Auto Include found it defined more than once in the Library,
   * those definitions, as `Child::candidates` gives them; left out otherwise.
   */
  candidates?: Array<AutoIncludeCandidate>,
  /**
   * When its name is bound to a subcircuit of another file, as `Child::bound` gives it; left
   * out otherwise. `host` is then None.
   */
  bound?: BoundTo,
};

/**
 * What a reading of one file depends on: with the core, its version and the options of the
 * reading, a reading with the same inputs gives the same result.
 */
export type FileInputs = {
  /**
   * The version of the core, with its commit: "0.6.1 (d96a7a66)".
   */
  core: string,
  /**
   * The version of the shape of the result ([`FILE_RESULT_FORMAT`]).
   */
  format: number,
  /**
   * The entry, as the request names it.
   */
  entry: string,
  /**
   * The file read, as the document names it.
   */
  file: string,
  /**
   * The files and packages the result depends on, each once: the file read, the files above
   * it, the files that define the subcircuits it instantiates and the files above those, and
   * the packages read.
   */
  files: Array<FileInput>,
  /**
   * The facts of the whole document the result depends on: where the names the file's levels
   * instantiate are defined, and the global nets.
   */
  outline: FileOutline,
  /**
   * Whether the result depends on the Library: Auto Include added the definition of a name the
   * file's levels instantiate, or one of those names is not defined in the document, which a
   * definition in the Library may come to define.
   */
  library: boolean,
};

/**
 * A file or package a reading of one file depends on.
 */
export type FileInput = {
  /**
   * "body", the file read; "context", a file above it, whose rules and definitions reach it
   * (10.1); "symbol", a file that defines a subcircuit it instantiates, or a file above that
   * one; "bound", a file that a name it instantiates is bound to, read for its ports
   * ([`rnl_runtime::Options::bindings`]), as its binding names it; "package", a package file
   * read.
   */
  role: "body" | "context" | "symbol" | "bound" | "package",
  /**
   * The file as the document names it (`SourceFile::path`); a package by its path as the files
   * given name it, a bundled one under `<bundled>/`, such as `<bundled>/0.4/rnl-std-all.rnl`.
   */
  path: string,
  /**
   * The first 16 hexadecimal digits of the SHA-256 of its text, as `OutlineFile::text_hash`.
   */
  hash: string,
  /**
   * What of the file the result depends on, when it is less than its text: of a file above,
   * the hash of its records (`OutlineFile::records_hash`); of a file that defines a subcircuit
   * instantiated, the hash of the symbols of its subcircuits (`FileSymbols::hash`). Not to be
   * relied on before a format version says so; left out for the others.
   */
  narrow?: string,
  /**
   * A package bundled with the core, which only a version of the core changes; left out
   * otherwise.
   */
  bundled?: boolean,
};

/**
 * The facts of the whole document a reading of one file depends on.
 */
export type FileOutline = {
  /**
   * Where each subcircuit the file's levels instantiate is defined, as [`FileChild`] gives it.
   */
  calls: Array<FileCall>,
  /**
   * The global nets, as `Outline::globals` gives them.
   */
  globals: Array<string>,
};

/**
 * Where a name a file's levels instantiate is defined.
 */
export type FileCall = { master: string, file: string | null, title: string | null };

/**
 * The symbols the subcircuits of a file give themselves (9.2.6) ([`crate::symbols`]).
 */
export type FileSymbols = {
  /**
   * The file, as the document names it.
   */
  file: string,
  /**
   * Its subcircuits, in the order of the file.
   */
  subckts: Array<SubcktSymbol>,
  /**
   * The hash of all of them, as `FileInput::narrow` gives it for a file that defines a
   * subcircuit instantiated.
   */
  hash: string,
  /**
   * The files the core asked for and did not get, as `Document::missing`.
   */
  missing: Array<string>,
};

/**
 * What the levels that instantiate a subcircuit use of it.
 */
export type SubcktSymbol = {
  title: string,
  /**
   * Its level, by its index in the document's levels.
   */
  host: number,
  ports: Array<string>,
  /**
   * The symbol it gives itself with `# @SET-SYMBOL`, as `Document::symbols` gives a symbol;
   * None when it gives itself none, and its instances are drawn with a default block symbol.
   */
  symbol: InspectedSymbol | null,
  /**
   * The first 16 hexadecimal digits of the SHA-256 of its title, its ports and its symbol.
   */
  hash: string,
};

/**
 * The geometry hints of the levels of a file of `entry`, given apart from its [`crate::FileResult`]
 * ([`crate::file_hints_cached`]): those [`Level::hints`] gives with [`BuildOptions::hints`].
 */
export type FileHints = {
  /**
   * The hints of each level of the file's Document, by its [`Level::host`]: every level is
   * there, with an empty list when it has none.
   */
  levels: Record<string, Array<LevelHint>>,
};

/**
 * What a file's answer was left without, given after it from the reading kept
 * ([`crate::file_rest_cached`]): its spans and the hints of its levels.
 */
export type FileRest = {
  /**
   * The spans of the file's Document, as [`Document::spans`] has them.
   */
  spans: Array<Span>,
  /**
   * The hints of its levels, as [`crate::file_hints_cached`] gives them.
   */
  hints: FileHints,
};

/**
 * One thing drawn on a level: a shape or a text, with the object it draws and its place in the
 * drawing order (11.6). A level lists its primitives in drawing order already.
 */
export type Primitive = {
  /**
   * The `data-id` of the SVG group that draws it; empty for a shape written in the scene. A
   * symbol's drawing, its pin names included, has its item, such as "item-3", a wire's drawing
   * its wire, such as "wire-0", and a flyline its own id, such as "flyline-0", as `Hit::id`
   * names them. Any other text has the name the diagnostics give it, such as "#R1::name" for
   * an instance's name or "a text" for a text written in the scene: several texts can share
   * it, and no hit has it.
   */
  owner: string,
  layer: Layer,
  /**
   * Its place within the layer, compared element by element (11.6).
   */
  order: Array<number>,
  /**
   * x0, y0, x1, y1: what it covers, in scene units; for a text, each run from its face's
   * ascender to its descender, leaning with it when italic, and the bars. A run the fonts do not
   * map covers its estimated width, which its glyphs in the system's font may pass.
   */
  bbox: [number, number, number, number],
} & Shape;

/**
 * The layers, drawn bottom first (11.6).
 */
export type Layer = "bottom" | "middle" | "top";

/**
 * What a primitive draws, by its `kind`, with points as x and y in scene units, y up: "path",
 * lines, arcs and curves (9.2.5), and arrow heads, which are filled triangles; "rect", with its
 * sides along the axes, by its lowest and highest corners; "circle"; "ellipse", with its axes
 * along x and y; "text"; "flyline", a line a viewer may show for a connection that is not drawn
 * yet (13.7), not a wire, by its two ends.
 *
 * A shape is filled first and then stroked along its outline with each of its `strokes`, first to
 * last; with no strokes it has no outline. The outline, and so its dashes, starts where a path or
 * a flyline starts; at a rectangle's corner of lowest x and highest y, along the side of highest
 * y first; and at the point of a circle or an ellipse of highest x. It goes round a rectangle,
 * circle or ellipse clockwise, as SVG and Canvas draw them on a screen with y down.
 *
 * A shape of no size is drawn as SVG draws it, which Canvas 2D does not always do: a rectangle
 * with no width or no height, and a circle or an ellipse with a radius of 0, draw nothing, filled
 * or stroked; a part of a path that stays at one point, such as a wire from a point to itself,
 * draws with each stroke only its caps, a dot as wide as the stroke with round caps, a square with
 * square caps and nothing with butt caps.
 */
export type Shape =
  | { "kind": "path", segments: Array<Segment>, strokes: Array<Stroke>, fill: Color | null }
  | { "kind": "rect", min: [number, number], max: [number, number], strokes: Array<Stroke>, fill: Color | null }
  | { "kind": "circle", center: [number, number], r: number, strokes: Array<Stroke>, fill: Color | null }
  | { "kind": "ellipse", center: [number, number], rx: number, ry: number, strokes: Array<Stroke>, fill: Color | null }
  | { "kind": "text" } & Text
  | { "kind": "flyline", points: [[number, number], [number, number]], strokes: Array<Stroke> };

/**
 * A piece of a path, by its `kind`: "move" starts a new part of the path at `to`, as every path
 * starts; "line" goes straight to `to`; "arc" is a circular arc of radius `r` to `to`, the longer
 * way round when `large`, counter-clockwise (y up) when `ccw`; "cubic" is a cubic Bézier curve
 * to `to` with the control points `c1` and `c2`; "close" goes back to where the part started.
 */
export type Segment =
  | { "kind": "move", to: [number, number] }
  | { "kind": "line", to: [number, number] }
  | { "kind": "arc", r: number, large: boolean, ccw: boolean, to: [number, number] }
  | { "kind": "cubic", c1: [number, number], c2: [number, number], to: [number, number] }
  | { "kind": "close" };

/**
 * A colour as the language writes it (9.3), which is as CSS does: `#` and 3, 4, 6 or 8
 * hexadecimal digits of either case, for red, green and blue and then, with 4 or 8, the opacity.
 * So "#1f4fd81a" is a faint blue; a reader that takes the opacity first, as Qt's and Android's
 * do, has to move it.
 */
export type Color = string;

/**
 * One stroke along a shape's outline, a line style (9.3) as the renderer resolved it: a frontend
 * draws it with these and nothing else. A "solid", "dashed", "dotted" or "dash-dot" line is one
 * stroke, the last three with their dashes; a "bold" line, one stroke twice as wide; a "double"
 * line, two strokes with butt caps and miter joins, one in the line's colour three times as wide
 * as each of its two lines and then one in the colour between them as wide as the gap; "none",
 * no stroke.
 */
export type Stroke = {
  color: Color,
  /**
   * The width in the stroke's `unit`, centred on the outline.
   */
  width: number,
  unit: Unit,
  /**
   * The lengths of the dashes and of the gaps between them, in turn, in the stroke's `unit`,
   * repeated along the outline; empty for an unbroken line.
   */
  dashes: Array<number>,
  /**
   * How far into the dashes the outline starts, in the stroke's `unit`: with 0, the first dash
   * starts where the outline starts.
   */
  dash_offset: number,
  cap: Cap,
  join: Join,
};

/**
 * The unit of a stroke's width and dashes: "scene", scene units, which zoom with the drawing;
 * "pixel", pixels of the screen, the same at every zoom. The hairline, a line 0 wide in the style
 * (9.3), is 1.2 pixels wide and a flyline 1 pixel. The SVG is the drawing at the level's `scale`,
 * where a pixel is one of the SVG's own; no dash or gap is shorter than a pixel there.
 */
export type Unit = "scene" | "pixel";

/**
 * The ends of an open line and of its dashes (9.3).
 */
export type Cap = "butt" | "round" | "square";

/**
 * The corners of a line (9.3). A miter that would be more than 4 times as long as the line is wide
 * is drawn as a bevel, as SVG does; Canvas's limit is 10 unless it is set.
 */
export type Join = "miter" | "round" | "bevel";

/**
 * A text (9.2.5, 13.6) as the core laid it out, with the metrics of the fonts shipped with it,
 * Noto Sans SC Regular and Bold (decision 0009). A frontend draws its `runs` and its `bars` and
 * nothing else, so it needs no alignment, baseline or measuring of its own; the other fields say
 * what the text is and how it was placed. Its glyphs read upright whatever turns it, or from
 * bottom to top when it is vertical.
 */
export type Text = {
  anchor: [number, number],
  /**
   * The lines, first to last, each a list of runs of the markup.
   */
  lines: Array<Array<Run>>,
  /**
   * The text height, the em of the font, in scene units.
   */
  size: number,
  color: Color,
  /**
   * The font family the style names, a hint (9.3): texts are laid out and drawn in the shipped
   * family.
   */
  font: string,
  bold: boolean,
  italic: boolean,
  /**
   * Where the anchor is along the lines, after turning (9.2.5).
   */
  halign: HAlign,
  /**
   * Where the anchor is across the lines, after turning.
   */
  valign: VAlign,
  /**
   * Turned a quarter counter-clockwise: the lines read from bottom to top, and each run is drawn
   * turned a quarter counter-clockwise about its `at`.
   */
  vertical: boolean,
  /**
   * Scene-space affine applied to all runs and bars.
   */
  transform?: [number, number, number, number, number, number],
  /**
   * The runs as laid out, drawn in the text's colour.
   */
  runs: Array<TextRun>,
  /**
   * The bars of its fractions and the lines over its overlined runs.
   */
  bars: Array<Bar>,
};

/**
 * A run of a laid-out text: `text` in one face and size, drawn from `at`, the start of its
 * baseline. Its glyphs follow each other by their advances in the face, with no kerning,
 * ligatures, spacing of punctuation or other shaping, so that the run is `width` long; in CSS,
 * `font-kerning: none`, `font-variant-ligatures: none`, `text-spacing-trim: space-all` and
 * `text-autospace: no-autospace`. Its spaces are drawn as they are, those at its ends too; in
 * SVG, with `xml:space="preserve"` on its own `text` element. A run of characters the fonts do not
 * map is drawn otherwise (`fallback`).
 */
export type TextRun = {
  text: string,
  /**
   * The start of its baseline, in scene units.
   */
  at: [number, number],
  /**
   * The font size, the em, in scene units.
   */
  size: number,
  /**
   * The sum of its characters' advances in its face, in scene units; for a `fallback` run, an
   * estimate.
   */
  width: number,
  /**
   * In Noto Sans SC Bold, else Regular.
   */
  bold: boolean,
  /**
   * Leaning, since the fonts have no italic face: a point of a glyph moves forward along the
   * baseline by 0.25 times its height above it, about 14°. Its advances are the upright face's.
   */
  italic: boolean,
  /**
   * Present, and true, when the fonts do not map the run: it holds whole grapheme clusters
   * (UAX #29), each a character with its combining marks, joiners and selectors, and each with a
   * character the fonts do not map. It is drawn in a font of the system's, in SVG the browser's
   * choice after the shipped family, bold, leaning and turned as the others, but not stretched
   * or squeezed: as wide as that font makes it, with the middle of its advance at the middle of
   * `width`, so that what the estimate misses falls to both sides alike; in SVG,
   * `text-anchor="middle"` there, and no `textLength`. The core cannot know that font, so `width`
   * is an estimate, each cluster as wide as a character of its class by the columns that East
   * Asian Width (UAX #11) gives it, as the unicode-width crate counts them for a string: none, as
   * a combining mark or a zero width space alone, 0; one, a narrow character, 0.55 of the size;
   * two or more, a wide or full-width character such as a hangul syllable, or an emoji with its
   * selectors, modifiers and joiners, the size.
   */
  fallback?: boolean,
};

/**
 * A straight line of a text, the bar of a fraction or the line over an overlined run (13.6),
 * between its two `points`, drawn with its stroke: in the text's colour, in scene units, with butt
 * caps.
 */
export type Bar = { points: [[number, number], [number, number]], stroke: Stroke };

/**
 * Where a text's anchor is along its lines: at their start, middle or end.
 */
export type HAlign = "start" | "middle" | "end";

/**
 * Where a text's anchor is across its lines: on the first line's baseline; at the top, the first
 * line's ascender, 1.16 times the size above its baseline; at the bottom, the last line's
 * descender, 0.288 times the size below its baseline; or in the middle, halfway between the two.
 * The lines are the fonts' line height apart, 1.448 times the size.
 */
export type VAlign = "baseline" | "top" | "middle" | "bottom";

/**
 * A piece of a line of text in one style (13.6), by its `kind`: "text", or "frac" for
 * `\frac{…}{…}`, the numerator over the denominator. Laid out, the numerator and the denominator
 * are at 0.8 of the fraction's size and centred on it; the fraction is as wide as the wider of
 * them and 0.15 of the size. The middle of its bar is at the middle of the em box, 0.38 of the
 * size above the baseline (the em box, which the ideographs fill, reaches from 0.12 of a run's
 * size below its baseline to 0.88 above it), and the bar is 0.06 of the size short of each end.
 * The numerator sits as low, and the denominator as high, as keeps the em boxes of their runs,
 * and their overlines, 0.1 of the size from the middle of the bar: with no scripts, fractions or
 * overlines in them, their baselines are 0.576 of the size above the fraction's and 0.424 below
 * it. A fraction's bar and an overline are 0.06 of their size wide, but at least 0.8 pixels at
 * the level's `scale`; the middle of an overline is 0.94 of its run's size above the run's
 * baseline, 0.06 above the top of the em box.
 */
export type Run =
  | { "kind": "text", text: string, style: RunStyle }
  | { "kind": "frac", num: Array<Run>, den: Array<Run>, style: RunStyle }
  | { "kind": "sqrt", radicand: Array<Run>, style: RunStyle };

/**
 * The style the markup gives a run (13.6).
 */
export type RunStyle = {
  /**
   * How far the run is raised: each `^` it is in adds 1 and each `_` takes 1 away, so the z of
   * `x^{y^{z}}` is at 2. Laid out, each level is 0.7 of the size of the level next to it towards
   * 0, with its baseline 0.35 of that size higher, or 0.15 of it lower; in a fraction, the levels
   * count from the fraction's.
   */
  level: number,
  bold: boolean,
  italic: boolean,
  /**
   * Force upright math content even when the whole text is italic.
   */
  upright?: boolean,
  overline: boolean,
};
