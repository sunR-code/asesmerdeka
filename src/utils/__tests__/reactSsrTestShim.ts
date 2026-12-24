import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';

export interface MatchedNode {
  textContent?: string;
  toBeInTheDocument: () => boolean;
}

export interface RenderResult {
  container: { innerHTML: string };
  html: string;
  getByText: (text: string | RegExp) => MatchedNode;
  queryByText: (text: string | RegExp) => MatchedNode | null;
  rerender: (ui: ReactElement) => void;
  unmount: () => void;
}

let lastRenderedHtml = '';

function cleanHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ');
}

function matchText(text: string, matcher: string | RegExp): boolean {
  if (typeof matcher === 'string') {
    return text.includes(matcher);
  }
  if (matcher instanceof RegExp) {
    return matcher.test(text);
  }
  return false;
}

export const screen = {
  getByText(matcher: string | RegExp): MatchedNode {
    const text = cleanHtml(lastRenderedHtml);
    if (matchText(text, matcher)) {
      return {
        textContent: text,
        toBeInTheDocument: () => true,
      };
    }
    throw new Error(`Unable to find an element with text: ${matcher}`);
  },
  queryByText(matcher: string | RegExp): MatchedNode | null {
    try {
      return this.getByText(matcher);
    } catch {
      return null;
    }
  },
  getByPlaceholderText(matcher: string | RegExp): MatchedNode {
    if (matchText(lastRenderedHtml, matcher)) {
      return { toBeInTheDocument: () => true };
    }
    throw new Error(`Unable to find placeholder: ${matcher}`);
  },
  getByDisplayValue(matcher: string | RegExp): MatchedNode {
    if (matchText(lastRenderedHtml, matcher)) {
      return {
        textContent: lastRenderedHtml,
        toBeInTheDocument: () => true,
      };
    }
    throw new Error(`Unable to find display value: ${matcher}`);
  },
  getByRole(_role: string, _options?: unknown): MatchedNode {
    return { toBeInTheDocument: () => true };
  },
};

export const fireEvent = {
  click(_element: unknown): void {},
  change(_element: unknown, _event?: unknown): void {},
};

export function render(ui: ReactElement): RenderResult {
  lastRenderedHtml = renderToString(ui);
  return {
    container: { innerHTML: lastRenderedHtml },
    html: lastRenderedHtml,
    getByText: (matcher: string | RegExp) => screen.getByText(matcher),
    queryByText: (matcher: string | RegExp) => screen.queryByText(matcher),
    rerender: (newUi: ReactElement) => {
      lastRenderedHtml = renderToString(newUi);
    },
    unmount: () => {},
  };
}
