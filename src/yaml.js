'use strict';
/**
 * 极简 YAML 子集解析器。
 *
 * 只支持本项目配置用到的语法：
 *   - 嵌套映射（缩进）
 *   - 列表（- 开头）
 *   - 内联数组 [a, b]、内联对象 {a: 1, b: 2}
 *   - 字符串（可带引号）、数字、true/false/null
 *   - # 注释（引号内的 # 不算）
 *
 * 不支持：多行字符串、锚点、标签、流式嵌套超过一层等。
 * 够用就好，不值得为此引入依赖。
 */

function stripComment(line) {
  let inS = false;
  let inD = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === '#' && !inS && !inD) {
      if (i === 0 || line[i - 1] === ' ' || line[i - 1] === '\t') return line.slice(0, i);
    }
  }
  return line;
}

/** 按分隔符切分，跳过引号和括号内部 */
function splitTop(s, sep = ',') {
  const out = [];
  let buf = '';
  let depth = 0;
  let inS = false;
  let inD = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === '[' || c === '{') depth++;
      else if (c === ']' || c === '}') depth--;
      else if (c === sep && depth === 0) {
        out.push(buf);
        buf = '';
        continue;
      }
    }
    buf += c;
  }
  if (buf.trim() !== '') out.push(buf);
  return out.map((x) => x.trim()).filter((x) => x !== '');
}

function parseScalar(raw) {
  let s = String(raw).trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === '[]') return [];
  if (s === '{}') return {};
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  if (/^-?\d*\.\d+$/.test(s)) return parseFloat(s);
  if (s.startsWith('[') && s.endsWith(']')) {
    return splitTop(s.slice(1, -1)).map(parseScalar);
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const obj = {};
    for (const part of splitTop(s.slice(1, -1))) {
      const idx = part.indexOf(':');
      if (idx === -1) continue;
      obj[part.slice(0, idx).trim()] = parseScalar(part.slice(idx + 1));
    }
    return obj;
  }
  if (
    (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
    (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
  ) {
    return s.slice(1, -1);
  }
  return s;
}

function tokenize(text) {
  const out = [];
  text.split(/\r?\n/).forEach((rawLine) => {
    const line = stripComment(rawLine).replace(/\s+$/, '');
    if (line.trim() === '' || line.trim() === '---') return;
    const indent = line.length - line.replace(/^\s+/, '').length;
    out.push({ indent, text: line.trim() });
  });
  return out;
}

function parseList(lines, i, indent) {
  const arr = [];
  while (i < lines.length && lines[i].indent === indent && lines[i].text.startsWith('-')) {
    const body = lines[i].text.replace(/^-\s?/, '');
    if (body === '') {
      if (i + 1 < lines.length && lines[i + 1].indent > indent) {
        const [val, j] = parseBlock(lines, i + 1, lines[i + 1].indent);
        arr.push(val);
        i = j;
      } else {
        arr.push(null);
        i++;
      }
      continue;
    }
    // "- key: value" 形式：把这一行当成子映射的首行
    if (/^[^:\s][^:]*:(\s|$)/.test(body)) {
      const subIndent = indent + 2;
      const sub = [{ indent: subIndent, text: body }];
      i++;
      while (i < lines.length && lines[i].indent > indent) {
        sub.push(lines[i]);
        i++;
      }
      const [val] = parseBlock(sub, 0, subIndent);
      arr.push(val);
      continue;
    }
    arr.push(parseScalar(body));
    i++;
  }
  return [arr, i];
}

function parseMap(lines, i, indent) {
  const obj = {};
  while (i < lines.length && lines[i].indent === indent && !lines[i].text.startsWith('-')) {
    const line = lines[i];
    const m = /^([^:]+):\s*(.*)$/.exec(line.text);
    if (!m) {
      i++;
      continue;
    }
    const key = m[1].trim().replace(/^['"]|['"]$/g, '');
    const rest = m[2].trim();
    if (rest === '') {
      if (i + 1 < lines.length && lines[i + 1].indent > indent) {
        const [val, j] = parseBlock(lines, i + 1, lines[i + 1].indent);
        obj[key] = val;
        i = j;
      } else {
        obj[key] = null;
        i++;
      }
    } else {
      obj[key] = parseScalar(rest);
      i++;
    }
  }
  return [obj, i];
}

function parseBlock(lines, i, indent) {
  if (i >= lines.length) return [{}, i];
  if (lines[i].text.startsWith('-')) return parseList(lines, i, indent);
  return parseMap(lines, i, indent);
}

function parse(text) {
  const lines = tokenize(text);
  if (lines.length === 0) return {};
  const [val] = parseBlock(lines, 0, lines[0].indent);
  return val;
}

module.exports = { parse, parseScalar, splitTop };
