import type { DefaultTreeAdapterTypes as T } from 'parse5';

export type Element = T.Element;
export type Node = T.Node;

export const isElement = (node: Node): node is Element => 'tagName' in node;
export const children = (node: Node): Element[] => ('childNodes' in node ? node.childNodes.filter(isElement) : []);
export const attr = (el: Element, name: string): string | undefined => el.attrs.find((a) => a.name === name)?.value;
export const classes = (el: Element): string[] => (attr(el, 'class') ?? '').split(/\s+/).filter(Boolean);

/** The element and everything below it, in document order. */
export function* walk(el: Element): Generator<Element> {
  yield el;
  for (const child of children(el)) yield* walk(child);
}

const SKIP = new Set(['script', 'style', 'template', 'noscript']);

export function textOf(node: Node): string {
  const read = (n: Node): string => {
    if (n.nodeName === '#text') return (n as T.TextNode).value;
    if (isElement(n) && SKIP.has(n.tagName)) return '';
    return 'childNodes' in n ? n.childNodes.map(read).join(' ') : '';
  };
  return read(node).replace(/\s+/g, ' ').trim();
}
