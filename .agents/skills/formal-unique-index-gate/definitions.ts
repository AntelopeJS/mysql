/** Text the model does not read, which stops the check. */
export class ModelError extends Error {}

export interface Column {
  readonly name: string;
  readonly type: string;
  readonly isGenerated: boolean;
  readonly isConstrained: boolean;
  readonly comment: string;
}

export interface Index {
  readonly name: string;
  readonly isUnique: boolean;
  readonly comment: string;
  readonly columns: readonly string[];
}

export function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let current = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (quote) {
      current += char;
      quote = char !== "'" || text.charAt(at + 1) === "'" ? quote : false;
      if (char === "'" && text.charAt(at + 1) === "'") {
        current += "'";
        at += 1;
      }
      continue;
    }
    if (char === "'") {
      quote = true;
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
    } else if (char === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current.trim());
  return parts;
}

function commentOf(definition: string): string {
  const found = /COMMENT '((?:[^']|'')*)'\s*$/.exec(definition.trim());
  return (found?.[1] ?? "").replaceAll("''", "'").replaceAll("\\\\", "\\");
}

export function columnOf(definition: string): Column {
  const found = /^`((?:[^`]|``)+)` (.+)$/s.exec(definition);
  if (!found?.[1] || found[2] === undefined) {
    throw new ModelError(`the server does not know the column definition ${definition}`);
  }
  const rest = found[2];
  const type = /^(.*?)(?: NULL| NOT NULL| GENERATED| COMMENT|$)/s.exec(rest)?.[1] ?? rest;
  return { name: found[1].replaceAll("``", "`"), type: type.trim().toLowerCase(), isGenerated: /GENERATED ALWAYS AS/.test(rest), isConstrained: / NOT NULL| DEFAULT (?!NULL)/.test(rest.replace(/ COMMENT '.*$/s, "")), comment: commentOf(rest) };
}

export function indexOf(definition: string): Index {
  const found = /^(UNIQUE )?INDEX `((?:[^`]|``)+)` \((.*)\) COMMENT '/s.exec(definition);
  if (!found?.[2] || found[3] === undefined) {
    throw new ModelError(`the server does not know the index definition ${definition}`);
  }
  const columns = [...found[3].matchAll(/`((?:[^`]|``)+)`/g)].map((one) => one[1] ?? "");
  return { name: found[2].replaceAll("``", "`"), isUnique: found[1] !== undefined, comment: commentOf(definition), columns };
}
