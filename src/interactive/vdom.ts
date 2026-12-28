/** A very small keyed DOM patcher, so that focus and pointer capture survive a redraw. */
export interface V {
  tag: string;
  svg: boolean;
  key?: string;
  attrs: Record<string, string | number | boolean | undefined>;
  children: V[];
  text?: string;
}
type Attrs = V['attrs'] & { key?: string };
type Child = V | string | number | false | null | undefined;

const make =
  (svg: boolean) =>
  (tag: string, attrs: Attrs = {}, ...children: Child[]): V => {
    const { key, ...rest } = attrs;
    const real = children.filter(
      (child): child is V | string | number => child !== false && child != null && child !== '',
    );
    const only = real.length === 1 && typeof real[0] !== 'object' ? String(real[0]) : undefined;
    return {
      tag,
      svg,
      attrs: rest,
      ...(key !== undefined && { key }),
      ...(only !== undefined && { text: only }),
      children:
        only === undefined
          ? real.map((child) =>
              typeof child === 'object'
                ? child
                : { tag: '#text', svg, attrs: {}, children: [], text: String(child) },
            )
          : [],
    };
  };
/** Describes an SVG element. */
export const s = make(true);
/** Describes an HTML element. */
export const h = make(false);

const SVG = 'http://www.w3.org/2000/svg';

function create(v: V, document: Document): Node {
  if (v.tag === '#text') return document.createTextNode(v.text ?? '');
  const node = v.svg ? document.createElementNS(SVG, v.tag) : document.createElement(v.tag);
  update(node, { ...v, attrs: {}, children: [], text: undefined }, v);
  return node;
}
function update(node: Node, old: V, next: V): void {
  if (old === next) return;
  if (next.tag === '#text') {
    if (old.text !== next.text) node.nodeValue = next.text ?? '';
    return;
  }
  const element = node as Element;
  for (const name in old.attrs) if (!(name in next.attrs)) element.removeAttribute(name);
  for (const name in next.attrs) {
    const value = next.attrs[name];
    if (value === old.attrs[name]) continue;
    if (value === undefined || value === false) element.removeAttribute(name);
    else element.setAttribute(name, value === true ? '' : String(value));
  }
  if (next.text !== undefined || old.text !== undefined) {
    if (old.text === next.text) return;
    element.textContent = next.text ?? '';
    if (next.text !== undefined) return;
    patch(element, [], next.children);
    return;
  }
  patch(element, old.children, next.children);
}

/** Turns the children of `parent`, described by `old`, into those described by `next`. */
export function patch(parent: Element, old: readonly V[], next: readonly V[]): void {
  if (old === next) return;
  const document = parent.ownerDocument;
  const keyed = new Map<string, [V, Node]>();
  const loose: [V, Node][] = [];
  old.forEach((v, index) => {
    const entry: [V, Node] = [v, parent.childNodes[index]!];
    if (v.key !== undefined) keyed.set(v.key, entry);
    else loose.push(entry);
  });
  let free = 0;
  const kept = new Set<Node>();
  const nodes = next.map((v) => {
    let entry: [V, Node] | undefined;
    if (v.key !== undefined) entry = keyed.get(v.key);
    else if (loose[free]) entry = loose[free++];
    if (!entry || entry[0].tag !== v.tag) return create(v, document);
    update(entry[1], entry[0], v);
    kept.add(entry[1]);
    return entry[1];
  });
  for (const [, node] of [...keyed.values(), ...loose])
    if (!kept.has(node)) parent.removeChild(node);
  nodes.forEach((node, index) => {
    const present = parent.childNodes[index] ?? null;
    if (present !== node) parent.insertBefore(node, present);
  });
}

/** An element whose children are redrawn from descriptions. */
export class Surface {
  private shown: V[] = [];
  constructor(readonly element: Element) {
    element.replaceChildren();
  }
  draw(next: V[]): void {
    patch(this.element, this.shown, next);
    this.shown = next;
  }
}

/** Creates an HTML element; `on` handlers are added with addEventListener. */
export function el<K extends keyof HTMLElementTagNameMap>(
  document: Document,
  tag: K,
  attrs: Record<string, string | number | boolean | undefined> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs))
    if (value !== undefined && value !== false)
      element.setAttribute(name, value === true ? '' : String(value));
  element.append(...children);
  return element;
}
