/**
 * Lightweight, self-contained Python subset interpreter with authentic CPython LEGB scoping.
 * Designed for Form 5 HKDSE ICT interactive notes (offline-first, zero external dependencies).
 */
(function (globalScope) {
  "use strict";

  class PyError extends Error {
    constructor(type, message, line) {
      super(`${type}: ${message}`);
      this.pyType = type;
      this.pyMessage = message;
      this.line = line || 1;
    }
  }

  class ReturnSignal {
    constructor(value) {
      this.value = value;
    }
  }
  class BreakSignal {}
  class ContinueSignal {}

  const UNSET = Symbol("UNSET");

  class PyTuple {
    constructor(items) {
      this.items = items;
    }
  }

  class PyFunction {
    constructor(name, params, defaults, body, env, isGlobalNames, localNames, defLine) {
      this.name = name;
      this.params = params;
      this.defaults = defaults;
      this.body = body;
      this.env = env;
      this.isGlobalNames = isGlobalNames;
      this.localNames = localNames;
      this.defLine = defLine;
    }
  }

  function formatPyValue(val, reprMode = false) {
    if (val === null || val === undefined) return "None";
    if (typeof val === "boolean") return val ? "True" : "False";
    if (typeof val === "number") {
      if (Object.is(val, -0)) return "0";
      return String(val);
    }
    if (typeof val === "string") {
      if (reprMode) {
        const escaped = val
          .replace(/\\/g, "\\\\")
          .replace(/'/g, "\\'")
          .replace(/\n/g, "\\n")
          .replace(/\t/g, "\\t");
        return `'${escaped}'`;
      }
      return val;
    }
    if (val instanceof PyTuple) {
      if (val.items.length === 1) {
        return `(${formatPyValue(val.items[0], true)},)`;
      }
      return `(${val.items.map((x) => formatPyValue(x, true)).join(", ")})`;
    }
    if (Array.isArray(val)) {
      return `[${val.map((x) => formatPyValue(x, true)).join(", ")}]`;
    }
    if (val instanceof PyFunction) {
      return `<function ${val.name}>`;
    }
    if (typeof val === "object") {
      const entries = Object.entries(val).map(
        ([k, v]) => `${formatPyValue(k, true)}: ${formatPyValue(v, true)}`
      );
      return `{${entries.join(", ")}}`;
    }
    return String(val);
  }

  function isTruthy(val) {
    if (val === null || val === undefined || val === false) return false;
    if (typeof val === "number") return val !== 0;
    if (typeof val === "string") return val.length > 0;
    if (val instanceof PyTuple) return val.items.length > 0;
    if (Array.isArray(val)) return val.length > 0;
    if (typeof val === "object") return Object.keys(val).length > 0;
    return true;
  }

  function pyEquals(a, b) {
    if (a === b) return true;
    if (a === null || b === null) return a === b;
    if (typeof a === "boolean" && typeof b === "number") return (a ? 1 : 0) === b;
    if (typeof a === "number" && typeof b === "boolean") return a === (b ? 1 : 0);
    if (a instanceof PyTuple && b instanceof PyTuple) {
      return a.items.length === b.items.length && a.items.every((x, i) => pyEquals(x, b.items[i]));
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((x, i) => pyEquals(x, b[i]));
    }
    return false;
  }

  // -------------------- Tokenizer --------------------
  const KEYWORDS = new Set([
    "def", "return", "if", "elif", "else", "while", "for", "in",
    "break", "continue", "pass", "global", "and", "or", "not",
    "True", "False", "None", "is"
  ]);

  function tokenize(source) {
    const lines = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const tokens = [];
    const indentStack = [0];
    let bracketDepth = 0;

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const lineNo = lineIdx + 1;
      const rawLine = lines[lineIdx];

      // Check blank or comment-only lines when not inside brackets
      let pos = 0;
      let indent = 0;
      while (pos < rawLine.length && (rawLine[pos] === " " || rawLine[pos] === "\t")) {
        indent += rawLine[pos] === "\t" ? 4 : 1;
        pos++;
      }

      if (pos >= rawLine.length || rawLine[pos] === "#") {
        continue;
      }

      if (bracketDepth === 0) {
        const topIndent = indentStack[indentStack.length - 1];
        if (indent > topIndent) {
          indentStack.push(indent);
          tokens.push({ type: "INDENT", value: indent, line: lineNo });
        } else if (indent < topIndent) {
          while (indentStack.length > 1 && indent < indentStack[indentStack.length - 1]) {
            indentStack.pop();
            tokens.push({ type: "DEDENT", value: indent, line: lineNo });
          }
          if (indent !== indentStack[indentStack.length - 1]) {
            throw new PyError("IndentationError", "unindent does not match any outer indentation level", lineNo);
          }
        }
      }

      while (pos < rawLine.length) {
        const ch = rawLine[pos];

        if (ch === " " || ch === "\t") {
          pos++;
          continue;
        }
        if (ch === "#") {
          break;
        }

        // f-string or normal string
        if (
          (ch === "f" || ch === "F") &&
          pos + 1 < rawLine.length &&
          (rawLine[pos + 1] === '"' || rawLine[pos + 1] === "'")
        ) {
          pos++;
          const strTok = readString(rawLine, pos, lineNo, true);
          tokens.push(strTok.token);
          pos = strTok.nextPos;
          continue;
        }

        if (ch === '"' || ch === "'") {
          const strTok = readString(rawLine, pos, lineNo, false);
          tokens.push(strTok.token);
          pos = strTok.nextPos;
          continue;
        }

        // Numbers
        if (/[0-9]/.test(ch) || (ch === "." && pos + 1 < rawLine.length && /[0-9]/.test(rawLine[pos + 1]))) {
          let start = pos;
          let hasDot = false;
          while (pos < rawLine.length) {
            const c = rawLine[pos];
            if (/[0-9]/.test(c)) {
              pos++;
            } else if (c === "." && !hasDot) {
              hasDot = true;
              pos++;
            } else {
              break;
            }
          }
          const numStr = rawLine.slice(start, pos);
          tokens.push({
            type: "NUMBER",
            value: hasDot ? parseFloat(numStr) : parseInt(numStr, 10),
            line: lineNo,
          });
          continue;
        }

        // Identifiers / keywords
        if (/[a-zA-Z_]/.test(ch)) {
          let start = pos;
          while (pos < rawLine.length && /[a-zA-Z0-9_]/.test(rawLine[pos])) {
            pos++;
          }
          const word = rawLine.slice(start, pos);
          if (KEYWORDS.has(word)) {
            tokens.push({ type: "KW", value: word, line: lineNo });
          } else {
            tokens.push({ type: "IDENT", value: word, line: lineNo });
          }
          continue;
        }

        // Multi-char operators
        const three = rawLine.slice(pos, pos + 3);
        if (three === "//=" || three === "**=") {
          tokens.push({ type: "OP", value: three, line: lineNo });
          pos += 3;
          continue;
        }
        const two = rawLine.slice(pos, pos + 2);
        if (
          ["==", "!=", "<=", ">=", "//", "**", "+=", "-=", "*=", "/=", "%="].includes(two)
        ) {
          tokens.push({ type: "OP", value: two, line: lineNo });
          pos += 2;
          continue;
        }

        // Brackets & single char ops
        if ("([{".includes(ch)) {
          bracketDepth++;
          tokens.push({ type: "PUNC", value: ch, line: lineNo });
          pos++;
          continue;
        }
        if (")]}".includes(ch)) {
          bracketDepth = Math.max(0, bracketDepth - 1);
          tokens.push({ type: "PUNC", value: ch, line: lineNo });
          pos++;
          continue;
        }
        if (",:.;".includes(ch)) {
          tokens.push({ type: "PUNC", value: ch, line: lineNo });
          pos++;
          continue;
        }
        if ("+-*/%<>=!".includes(ch)) {
          tokens.push({ type: "OP", value: ch, line: lineNo });
          pos++;
          continue;
        }

        throw new PyError("SyntaxError", `invalid character '${ch}'`, lineNo);
      }

      if (bracketDepth === 0) {
        tokens.push({ type: "NEWLINE", value: "\n", line: lineNo });
      }
    }

    while (indentStack.length > 1) {
      indentStack.pop();
      tokens.push({ type: "DEDENT", value: 0, line: lines.length });
    }
    tokens.push({ type: "EOF", value: "", line: lines.length });
    return tokens;
  }

  function readString(line, pos, lineNo, isFString) {
    const quote = line[pos];
    pos++;
    let out = "";
    while (pos < line.length) {
      const ch = line[pos];
      if (ch === "\\") {
        pos++;
        if (pos >= line.length) {
          throw new PyError("SyntaxError", "unterminated string literal", lineNo);
        }
        const esc = line[pos];
        if (esc === "n") out += "\n";
        else if (esc === "t") out += "\t";
        else if (esc === "\\") out += "\\";
        else if (esc === "'") out += "'";
        else if (esc === '"') out += '"';
        else out += "\\" + esc;
        pos++;
      } else if (ch === quote) {
        pos++;
        return {
          token: { type: isFString ? "FSTRING" : "STRING", value: out, line: lineNo },
          nextPos: pos,
        };
      } else {
        out += ch;
        pos++;
      }
    }
    throw new PyError("SyntaxError", "unterminated string literal", lineNo);
  }

  // -------------------- Parser --------------------
  class Parser {
    constructor(tokens) {
      this.tokens = tokens;
      this.pos = 0;
    }

    peek(offset = 0) {
      return this.tokens[this.pos + offset] || this.tokens[this.tokens.length - 1];
    }

    consume() {
      return this.tokens[this.pos++];
    }

    match(type, value) {
      const t = this.peek();
      if (t.type === type && (value === undefined || t.value === value)) {
        this.pos++;
        return t;
      }
      return null;
    }

    expect(type, value, msg) {
      const t = this.peek();
      if (t.type === type && (value === undefined || t.value === value)) {
        this.pos++;
        return t;
      }
      throw new PyError("SyntaxError", msg || `expected ${value || type}, got '${t.value}'`, t.line);
    }

    parseProgram() {
      const stmts = [];
      while (this.peek().type !== "EOF") {
        while (this.match("NEWLINE")) {}
        if (this.peek().type === "EOF") break;
        stmts.push(this.parseStatement());
      }
      return stmts;
    }

    parseBlock(parentLine) {
      this.expect("PUNC", ":", "expected ':'");
      this.expect("NEWLINE", undefined, "expected an indented block");
      this.expect("INDENT", undefined, "expected an indented block");
      const stmts = [];
      while (this.peek().type !== "DEDENT" && this.peek().type !== "EOF") {
        while (this.match("NEWLINE")) {}
        if (this.peek().type === "DEDENT" || this.peek().type === "EOF") break;
        stmts.push(this.parseStatement());
      }
      this.match("DEDENT");
      if (stmts.length === 0) {
        throw new PyError("IndentationError", "expected an indented block", parentLine);
      }
      return stmts;
    }

    parseStatement() {
      const t = this.peek();
      if (t.type === "KW") {
        if (t.value === "def") return this.parseDef();
        if (t.value === "if") return this.parseIf();
        if (t.value === "while") return this.parseWhile();
        if (t.value === "for") return this.parseFor();
        if (t.value === "return") return this.parseReturn();
        if (t.value === "global") return this.parseGlobal();
        if (t.value === "pass") {
          this.consume();
          this.consumeEndOfLine();
          return { kind: "Pass", line: t.line };
        }
        if (t.value === "break") {
          this.consume();
          this.consumeEndOfLine();
          return { kind: "Break", line: t.line };
        }
        if (t.value === "continue") {
          this.consume();
          this.consumeEndOfLine();
          return { kind: "Continue", line: t.line };
        }
      }

      // Expression or assignment
      const firstExpr = this.parseTupleOrExpr();
      const next = this.peek();

      if (next.type === "OP" && next.value === "=") {
        this.consume();
        const rhs = this.parseTupleOrExpr();
        this.consumeEndOfLine();
        return { kind: "Assign", target: firstExpr, value: rhs, line: t.line };
      }

      if (
        next.type === "OP" &&
        ["+=", "-=", "*=", "/=", "//=", "%=", "**="].includes(next.value)
      ) {
        const op = this.consume().value;
        const rhs = this.parseTupleOrExpr();
        this.consumeEndOfLine();
        return { kind: "AugAssign", target: firstExpr, op, value: rhs, line: t.line };
      }

      this.consumeEndOfLine();
      return { kind: "ExprStmt", expr: firstExpr, line: t.line };
    }

    consumeEndOfLine() {
      if (this.peek().type === "EOF" || this.peek().type === "DEDENT") return;
      if (this.match("PUNC", ";")) return;
      this.expect("NEWLINE", undefined, "unexpected syntax after statement");
    }

    parseDef() {
      const defTok = this.consume();
      const nameTok = this.expect("IDENT", undefined, "expected function name");
      this.expect("PUNC", "(", "expected '('");
      const params = [];
      const defaults = {};
      while (!this.match("PUNC", ")")) {
        const pTok = this.expect("IDENT", undefined, "expected parameter name");
        params.push(pTok.value);
        if (this.match("OP", "=")) {
          defaults[pTok.value] = this.parseExpr();
        }
        if (!this.match("PUNC", ",")) {
          this.expect("PUNC", ")", "expected ')' or ','");
          break;
        }
      }
      const body = this.parseBlock(defTok.line);
      return { kind: "Def", name: nameTok.value, params, defaults, body, line: defTok.line };
    }

    parseIf() {
      const ifTok = this.consume();
      const branches = [];
      const cond = this.parseExpr();
      const body = this.parseBlock(ifTok.line);
      branches.push({ cond, body });

      while (this.peek().type === "KW" && this.peek().value === "elif") {
        const elifTok = this.consume();
        const eCond = this.parseExpr();
        const eBody = this.parseBlock(elifTok.line);
        branches.push({ cond: eCond, body: eBody });
      }

      let elseBody = null;
      if (this.peek().type === "KW" && this.peek().value === "else") {
        const elseTok = this.consume();
        elseBody = this.parseBlock(elseTok.line);
      }
      return { kind: "If", branches, elseBody, line: ifTok.line };
    }

    parseWhile() {
      const wTok = this.consume();
      const cond = this.parseExpr();
      const body = this.parseBlock(wTok.line);
      return { kind: "While", cond, body, line: wTok.line };
    }

    parseFor() {
      const fTok = this.consume();
      const targets = [this.expect("IDENT", undefined, "expected loop variable").value];
      while (this.match("PUNC", ",")) {
        targets.push(this.expect("IDENT", undefined, "expected loop variable").value);
      }
      this.expect("KW", "in", "expected 'in'");
      const iter = this.parseTupleOrExpr();
      const body = this.parseBlock(fTok.line);
      return { kind: "For", targets, iter, body, line: fTok.line };
    }

    parseReturn() {
      const rTok = this.consume();
      if (
        this.peek().type === "NEWLINE" ||
        this.peek().type === "EOF" ||
        this.peek().type === "DEDENT" ||
        this.peek().type === "PUNC" && this.peek().value === ";"
      ) {
        this.consumeEndOfLine();
        return { kind: "Return", value: null, line: rTok.line };
      }
      const value = this.parseTupleOrExpr();
      this.consumeEndOfLine();
      return { kind: "Return", value, line: rTok.line };
    }

    parseGlobal() {
      const gTok = this.consume();
      const names = [this.expect("IDENT", undefined, "expected variable name").value];
      while (this.match("PUNC", ",")) {
        names.push(this.expect("IDENT", undefined, "expected variable name").value);
      }
      this.consumeEndOfLine();
      return { kind: "Global", names, line: gTok.line };
    }

    parseTupleOrExpr() {
      const first = this.parseExpr();
      if (this.peek().type === "PUNC" && this.peek().value === ",") {
        const items = [first];
        while (this.match("PUNC", ",")) {
          if (
            this.peek().type === "NEWLINE" ||
            this.peek().type === "EOF" ||
            (this.peek().type === "OP" && this.peek().value === "=") ||
            (this.peek().type === "PUNC" && [")", "]"].includes(this.peek().value))
          ) {
            break;
          }
          items.push(this.parseExpr());
        }
        return { kind: "Tuple", items, line: first.line };
      }
      return first;
    }

    parseExpr() {
      return this.parseTernary();
    }

    parseTernary() {
      const expr = this.parseOr();
      if (this.peek().type === "KW" && this.peek().value === "if") {
        const line = this.consume().line;
        const cond = this.parseOr();
        this.expect("KW", "else", "expected 'else' in conditional expression");
        const elseExpr = this.parseTernary();
        return { kind: "Ternary", trueExpr: expr, cond, falseExpr: elseExpr, line };
      }
      return expr;
    }

    parseOr() {
      let left = this.parseAnd();
      while (this.peek().type === "KW" && this.peek().value === "or") {
        const line = this.consume().line;
        const right = this.parseAnd();
        left = { kind: "BoolOp", op: "or", left, right, line };
      }
      return left;
    }

    parseAnd() {
      let left = this.parseNot();
      while (this.peek().type === "KW" && this.peek().value === "and") {
        const line = this.consume().line;
        const right = this.parseNot();
        left = { kind: "BoolOp", op: "and", left, right, line };
      }
      return left;
    }

    parseNot() {
      if (this.peek().type === "KW" && this.peek().value === "not") {
        const line = this.consume().line;
        return { kind: "Unary", op: "not", arg: this.parseNot(), line };
      }
      return this.parseCompare();
    }

    parseCompare() {
      let left = this.parseAddSub();
      const ops = [];
      const comparators = [];

      while (true) {
        const t = this.peek();
        if (t.type === "OP" && ["==", "!=", "<", "<=", ">", ">="].includes(t.value)) {
          ops.push(this.consume().value);
          comparators.push(this.parseAddSub());
        } else if (t.type === "KW" && t.value === "in") {
          this.consume();
          ops.push("in");
          comparators.push(this.parseAddSub());
        } else if (
          t.type === "KW" &&
          t.value === "not" &&
          this.peek(1).type === "KW" &&
          this.peek(1).value === "in"
        ) {
          this.consume();
          this.consume();
          ops.push("not in");
          comparators.push(this.parseAddSub());
        } else if (t.type === "KW" && t.value === "is") {
          this.consume();
          if (this.match("KW", "not")) {
            ops.push("is not");
          } else {
            ops.push("is");
          }
          comparators.push(this.parseAddSub());
        } else {
          break;
        }
      }

      if (ops.length === 0) return left;
      return { kind: "Compare", left, ops, comparators, line: left.line };
    }

    parseAddSub() {
      let left = this.parseMulDiv();
      while (this.peek().type === "OP" && (this.peek().value === "+" || this.peek().value === "-")) {
        const op = this.consume().value;
        const right = this.parseMulDiv();
        left = { kind: "BinOp", op, left, right, line: left.line };
      }
      return left;
    }

    parseMulDiv() {
      let left = this.parseUnary();
      while (
        this.peek().type === "OP" &&
        ["*", "/", "//", "%"].includes(this.peek().value)
      ) {
        const op = this.consume().value;
        const right = this.parseUnary();
        left = { kind: "BinOp", op, left, right, line: left.line };
      }
      return left;
    }

    parseUnary() {
      if (this.peek().type === "OP" && (this.peek().value === "-" || this.peek().value === "+")) {
        const t = this.consume();
        return { kind: "Unary", op: t.value, arg: this.parseUnary(), line: t.line };
      }
      return this.parsePower();
    }

    parsePower() {
      let base = this.parsePostfix();
      if (this.peek().type === "OP" && this.peek().value === "**") {
        const line = this.consume().line;
        const exp = this.parseUnary();
        return { kind: "BinOp", op: "**", left: base, right: exp, line };
      }
      return base;
    }

    parsePostfix() {
      let expr = this.parsePrimary();
      while (true) {
        if (this.match("PUNC", "(")) {
          const args = [];
          const kwargs = {};
          while (!this.match("PUNC", ")")) {
            if (
              this.peek().type === "IDENT" &&
              this.peek(1).type === "OP" &&
              this.peek(1).value === "="
            ) {
              const kwName = this.consume().value;
              this.consume(); // =
              kwargs[kwName] = this.parseExpr();
            } else {
              args.push(this.parseExpr());
            }
            if (!this.match("PUNC", ",")) {
              this.expect("PUNC", ")", "expected ')'");
              break;
            }
          }
          expr = { kind: "Call", callee: expr, args, kwargs, line: expr.line };
        } else if (this.match("PUNC", "[")) {
          let start = null;
          let end = null;
          let isSlice = false;
          if (!this.match("PUNC", ":")) {
            start = this.parseExpr();
            if (this.match("PUNC", ":")) isSlice = true;
          } else {
            isSlice = true;
          }
          if (isSlice && !this.match("PUNC", "]")) {
            end = this.parseExpr();
            this.expect("PUNC", "]", "expected ']'");
          } else if (!isSlice) {
            this.expect("PUNC", "]", "expected ']'");
          }
          expr = isSlice
            ? { kind: "Slice", target: expr, start, end, line: expr.line }
            : { kind: "Subscript", target: expr, index: start, line: expr.line };
        } else if (this.match("PUNC", ".")) {
          const attr = this.expect("IDENT", undefined, "expected attribute name").value;
          expr = { kind: "Attr", obj: expr, attr, line: expr.line };
        } else {
          break;
        }
      }
      return expr;
    }

    parsePrimary() {
      const t = this.peek();
      if (t.type === "NUMBER" || t.type === "STRING") {
        this.consume();
        return { kind: "Literal", value: t.value, line: t.line };
      }
      if (t.type === "FSTRING") {
        this.consume();
        return { kind: "FString", raw: t.value, line: t.line };
      }
      if (t.type === "KW") {
        if (t.value === "True") {
          this.consume();
          return { kind: "Literal", value: true, line: t.line };
        }
        if (t.value === "False") {
          this.consume();
          return { kind: "Literal", value: false, line: t.line };
        }
        if (t.value === "None") {
          this.consume();
          return { kind: "Literal", value: null, line: t.line };
        }
      }
      if (t.type === "IDENT") {
        this.consume();
        return { kind: "Var", name: t.value, line: t.line };
      }
      if (this.match("PUNC", "(")) {
        if (this.match("PUNC", ")")) {
          return { kind: "Tuple", items: [], line: t.line };
        }
        const inner = this.parseTupleOrExpr();
        this.expect("PUNC", ")", "expected ')'");
        return inner;
      }
      if (this.match("PUNC", "[")) {
        const items = [];
        while (!this.match("PUNC", "]")) {
          items.push(this.parseExpr());
          if (!this.match("PUNC", ",")) {
            this.expect("PUNC", "]", "expected ']'");
            break;
          }
        }
        return { kind: "List", items, line: t.line };
      }
      if (this.match("PUNC", "{")) {
        const entries = [];
        while (!this.match("PUNC", "}")) {
          const key = this.parseExpr();
          this.expect("PUNC", ":", "expected ':'");
          const val = this.parseExpr();
          entries.push({ key, val });
          if (!this.match("PUNC", ",")) {
            this.expect("PUNC", "}", "expected '}'");
            break;
          }
        }
        return { kind: "Dict", entries, line: t.line };
      }
      throw new PyError("SyntaxError", `unexpected token '${t.value}'`, t.line);
    }
  }

  // -------------------- Scope Analyzer (CPython-style) --------------------
  function collectFunctionScopeInfo(params, stmts) {
    const globals = new Set();
    const assigned = new Set(params);

    function collectTargetNames(target) {
      if (!target) return;
      if (target.kind === "Var") assigned.add(target.name);
      else if (target.kind === "Tuple") target.items.forEach(collectTargetNames);
    }

    function scan(nodeList) {
      for (const s of nodeList) {
        if (s.kind === "Global") {
          s.names.forEach((n) => globals.add(n));
        } else if (s.kind === "Assign" || s.kind === "AugAssign") {
          collectTargetNames(s.target);
        } else if (s.kind === "Def") {
          assigned.add(s.name);
        } else if (s.kind === "For") {
          s.targets.forEach((n) => assigned.add(n));
          scan(s.body);
        } else if (s.kind === "While") {
          scan(s.body);
        } else if (s.kind === "If") {
          s.branches.forEach((b) => scan(b.body));
          if (s.elseBody) scan(s.elseBody);
        }
      }
    }

    scan(stmts);
    // Any variable assigned (and not declared global) is strictly local to this function
    const locals = new Set([...assigned].filter((name) => !globals.has(name)));
    return { globals, locals };
  }

  // -------------------- Evaluator --------------------
  function runPython(source) {
    const output = [];
    const scopeEvents = [];
    let steps = 0;
    const MAX_STEPS = 12000;

    const globalFrame = Object.create(null);
    const rootEnv = {
      name: "<module>",
      vars: globalFrame,
      parent: null,
      globals: new Set(),
      locals: null, // module level
    };

    const builtins = {
      print: (...args) => {
        const kw = args[args.length - 1];
        let items = args;
        let sep = " ";
        let end = "\n";
        if (kw && kw.__kwargs) {
          items = args.slice(0, -1);
          if ("sep" in kw.values) sep = formatPyValue(kw.values.sep);
          if ("end" in kw.values) end = formatPyValue(kw.values.end);
        }
        const text = items.map((x) => formatPyValue(x, false)).join(sep) + end;
        output.push(text);
        return null;
      },
      len: (x) => {
        if (typeof x === "string" || Array.isArray(x)) return x.length;
        if (x instanceof PyTuple) return x.items.length;
        if (x && typeof x === "object") return Object.keys(x).length;
        throw new PyError("TypeError", `object has no len()`, 1);
      },
      range: (...args) => {
        let start = 0, stop = 0, step = 1;
        if (args.length === 1) stop = args[0];
        else if (args.length === 2) { start = args[0]; stop = args[1]; }
        else if (args.length === 3) { start = args[0]; stop = args[1]; step = args[2]; }
        else throw new PyError("TypeError", "range expected 1 to 3 arguments", 1);
        if (step === 0) throw new PyError("ValueError", "range() arg 3 must not be zero", 1);
        const res = [];
        if (step > 0) for (let i = start; i < stop; i += step) res.push(i);
        else for (let i = start; i > stop; i += step) res.push(i);
        return res;
      },
      int: (x) => {
        const n = parseInt(x, 10);
        if (Number.isNaN(n)) throw new PyError("ValueError", `invalid literal for int(): ${formatPyValue(x, true)}`, 1);
        return n;
      },
      float: (x) => {
        const n = parseFloat(x);
        if (Number.isNaN(n)) throw new PyError("ValueError", `could not convert to float: ${formatPyValue(x, true)}`, 1);
        return n;
      },
      str: (x) => formatPyValue(x, false),
      bool: (x) => isTruthy(x),
      abs: (x) => Math.abs(x),
      round: (x, nd = 0) => {
        const factor = Math.pow(10, nd);
        return Math.round(x * factor) / factor;
      },
      min: (...args) => {
        const arr = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
        return Math.min(...arr);
      },
      max: (...args) => {
        const arr = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
        return Math.max(...arr);
      },
      sum: (arr) => arr.reduce((a, b) => a + b, 0),
      list: (x) => {
        if (x === undefined) return [];
        if (typeof x === "string") return x.split("");
        if (Array.isArray(x)) return [...x];
        if (x instanceof PyTuple) return [...x.items];
        return [];
      },
      type: (x) => {
        if (x === null) return "<class 'NoneType'>";
        if (typeof x === "boolean") return "<class 'bool'>";
        if (typeof x === "number") return Number.isInteger(x) ? "<class 'int'>" : "<class 'float'>";
        if (typeof x === "string") return "<class 'str'>";
        if (Array.isArray(x)) return "<class 'list'>";
        if (x instanceof PyTuple) return "<class 'tuple'>";
        if (x instanceof PyFunction) return "<class 'function'>";
        return "<class 'dict'>";
      },
    };

    function snapshotVars(varsObj) {
      const snap = {};
      for (const [k, v] of Object.entries(varsObj)) {
        if (v !== UNSET && !(v instanceof PyFunction)) {
          snap[k] = formatPyValue(v, true);
        }
      }
      return snap;
    }

    function lookupVar(name, env, line) {
      // Module level
      if (env.locals === null) {
        if (name in env.vars && env.vars[name] !== UNSET) return env.vars[name];
        if (name in builtins) return builtins[name];
        throw new PyError("NameError", `name '${name}' is not defined`, line);
      }

      // Inside function: check if declared global
      if (env.globals.has(name)) {
        if (name in globalFrame && globalFrame[name] !== UNSET) return globalFrame[name];
        if (name in builtins) return builtins[name];
        throw new PyError("NameError", `name '${name}' is not defined`, line);
      }

      // Check if strictly local to this function
      if (env.locals.has(name)) {
        if (name in env.vars && env.vars[name] !== UNSET) {
          return env.vars[name];
        }
        throw new PyError(
          "UnboundLocalError",
          `cannot access local variable '${name}' where it is not associated with a value`,
          line
        );
      }

      // Walk enclosing scopes up to module
      let cur = env.parent;
      while (cur) {
        if (name in cur.vars && cur.vars[name] !== UNSET) {
          return cur.vars[name];
        }
        cur = cur.parent;
      }

      if (name in builtins) return builtins[name];
      throw new PyError("NameError", `name '${name}' is not defined`, line);
    }

    function assignVar(name, value, env, line) {
      if (env.locals === null) {
        env.vars[name] = value;
        return;
      }
      if (env.globals.has(name)) {
        globalFrame[name] = value;
        return;
      }
      env.vars[name] = value;
    }

    function assignTarget(target, value, env, line) {
      if (target.kind === "Var") {
        assignVar(target.name, value, env, line);
      } else if (target.kind === "Tuple") {
        const items = value instanceof PyTuple ? value.items : Array.isArray(value) ? value : null;
        if (!items || items.length !== target.items.length) {
          throw new PyError("ValueError", "cannot unpack values", line);
        }
        target.items.forEach((sub, i) => assignTarget(sub, items[i], env, line));
      } else if (target.kind === "Subscript") {
        const container = evalExpr(target.target, env);
        const idx = evalExpr(target.index, env);
        container[idx] = value;
      } else {
        throw new PyError("SyntaxError", "cannot assign to expression", line);
      }
    }

    function applyBinOp(op, l, r, line) {
      if (op === "+") {
        if (typeof l === "string" && typeof r === "string") return l + r;
        if (Array.isArray(l) && Array.isArray(r)) return [...l, ...r];
        if (typeof l === "number" && typeof r === "number") return l + r;
        throw new PyError("TypeError", `unsupported operand type(s) for +`, line);
      }
      if (op === "-") return l - r;
      if (op === "*") {
        if (typeof l === "string" && typeof r === "number") return l.repeat(Math.max(0, r));
        if (typeof l === "number" && typeof r === "string") return r.repeat(Math.max(0, l));
        return l * r;
      }
      if (op === "/") {
        if (r === 0) throw new PyError("ZeroDivisionError", "division by zero", line);
        return l / r;
      }
      if (op === "//") {
        if (r === 0) throw new PyError("ZeroDivisionError", "integer division or modulo by zero", line);
        return Math.floor(l / r);
      }
      if (op === "%") {
        if (r === 0) throw new PyError("ZeroDivisionError", "integer division or modulo by zero", line);
        return ((l % r) + r) % r;
      }
      if (op === "**") return Math.pow(l, r);
      throw new PyError("SyntaxError", `unknown operator ${op}`, line);
    }

    function evalFString(raw, env, line) {
      let result = "";
      let i = 0;
      while (i < raw.length) {
        if (raw[i] === "{") {
          if (raw[i + 1] === "{") {
            result += "{";
            i += 2;
            continue;
          }
          let depth = 1;
          let j = i + 1;
          while (j < raw.length && depth > 0) {
            if (raw[j] === "{") depth++;
            else if (raw[j] === "}") depth--;
            j++;
          }
          if (depth !== 0) throw new PyError("SyntaxError", "f-string: expecting '}'", line);
          const inner = raw.slice(i + 1, j - 1).trim();
          const exprTokens = tokenize(inner);
          const exprParser = new Parser(exprTokens);
          const exprAst = exprParser.parseExpr();
          const val = evalExpr(exprAst, env);
          result += formatPyValue(val, false);
          i = j;
        } else if (raw[i] === "}" && raw[i + 1] === "}") {
          result += "}";
          i += 2;
        } else {
          result += raw[i];
          i++;
        }
      }
      return result;
    }

    function evalExpr(node, env) {
      switch (node.kind) {
        case "Literal":
          return node.value;
        case "FString":
          return evalFString(node.raw, env, node.line);
        case "Var":
          return lookupVar(node.name, env, node.line);
        case "Tuple":
          return new PyTuple(node.items.map((x) => evalExpr(x, env)));
        case "List":
          return node.items.map((x) => evalExpr(x, env));
        case "Dict": {
          const obj = {};
          for (const e of node.entries) {
            obj[evalExpr(e.key, env)] = evalExpr(e.val, env);
          }
          return obj;
        }
        case "Unary": {
          const v = evalExpr(node.arg, env);
          if (node.op === "-") return -v;
          if (node.op === "+") return +v;
          if (node.op === "not") return !isTruthy(v);
          return v;
        }
        case "BinOp":
          return applyBinOp(
            node.op,
            evalExpr(node.left, env),
            evalExpr(node.right, env),
            node.line
          );
        case "BoolOp": {
          const l = evalExpr(node.left, env);
          if (node.op === "or") return isTruthy(l) ? l : evalExpr(node.right, env);
          return isTruthy(l) ? evalExpr(node.right, env) : l;
        }
        case "Ternary":
          return isTruthy(evalExpr(node.cond, env))
            ? evalExpr(node.trueExpr, env)
            : evalExpr(node.falseExpr, env);
        case "Compare": {
          let leftVal = evalExpr(node.left, env);
          for (let i = 0; i < node.ops.length; i++) {
            const op = node.ops[i];
            const rightVal = evalExpr(node.comparators[i], env);
            let ok = false;
            if (op === "==") ok = pyEquals(leftVal, rightVal);
            else if (op === "!=") ok = !pyEquals(leftVal, rightVal);
            else if (op === "<") ok = leftVal < rightVal;
            else if (op === "<=") ok = leftVal <= rightVal;
            else if (op === ">") ok = leftVal > rightVal;
            else if (op === ">=") ok = leftVal >= rightVal;
            else if (op === "in") {
              if (typeof rightVal === "string") ok = rightVal.includes(leftVal);
              else if (Array.isArray(rightVal)) ok = rightVal.some((x) => pyEquals(x, leftVal));
              else if (rightVal instanceof PyTuple) ok = rightVal.items.some((x) => pyEquals(x, leftVal));
              else if (rightVal && typeof rightVal === "object") ok = String(leftVal) in rightVal;
            } else if (op === "not in") {
              if (typeof rightVal === "string") ok = !rightVal.includes(leftVal);
              else if (Array.isArray(rightVal)) ok = !rightVal.some((x) => pyEquals(x, leftVal));
              else if (rightVal instanceof PyTuple) ok = !rightVal.items.some((x) => pyEquals(x, leftVal));
              else if (rightVal && typeof rightVal === "object") ok = !(String(leftVal) in rightVal);
            } else if (op === "is") ok = leftVal === rightVal;
            else if (op === "is not") ok = leftVal !== rightVal;
            if (!ok) return false;
            leftVal = rightVal;
          }
          return true;
        }
        case "Subscript": {
          const target = evalExpr(node.target, env);
          let idx = evalExpr(node.index, env);
          if (typeof idx === "number" && idx < 0 && (Array.isArray(target) || typeof target === "string")) {
            idx = target.length + idx;
          }
          if (target instanceof PyTuple) return target.items[idx];
          return target[idx];
        }
        case "Slice": {
          const target = evalExpr(node.target, env);
          const s = node.start === null ? 0 : evalExpr(node.start, env);
          const e = node.end === null ? undefined : evalExpr(node.end, env);
          if (target instanceof PyTuple) return new PyTuple(target.items.slice(s, e));
          return target.slice(s, e);
        }
        case "Attr": {
          const obj = evalExpr(node.obj, env);
          const attr = node.attr;
          if (Array.isArray(obj)) {
            if (attr === "append") return (v) => { obj.push(v); return null; };
            if (attr === "pop") return (i) => i === undefined ? obj.pop() : obj.splice(i, 1)[0];
            if (attr === "clear") return () => { obj.length = 0; return null; };
          }
          if (typeof obj === "string") {
            if (attr === "upper") return () => obj.toUpperCase();
            if (attr === "lower") return () => obj.toLowerCase();
            if (attr === "strip") return () => obj.trim();
            if (attr === "split") return (sep) => sep === undefined ? obj.trim().split(/\s+/) : obj.split(sep);
          }
          throw new PyError("AttributeError", `object has no attribute '${attr}'`, node.line);
        }
        case "Call": {
          const fn = evalExpr(node.callee, env);
          const posArgs = node.args.map((a) => evalExpr(a, env));
          const kwArgs = {};
          let hasKw = false;
          for (const [k, v] of Object.entries(node.kwargs)) {
            kwArgs[k] = evalExpr(v, env);
            hasKw = true;
          }

          if (typeof fn === "function") {
            try {
              if (fn === builtins.print && hasKw) {
                return fn(...posArgs, { __kwargs: true, values: kwArgs });
              }
              return fn(...posArgs);
            } catch (err) {
              if (err instanceof PyError) {
                err.line = node.line;
                throw err;
              }
              throw new PyError("RuntimeError", err.message, node.line);
            }
          }

          if (fn instanceof PyFunction) {
            const localVars = Object.create(null);
            for (const loc of fn.localNames) localVars[loc] = UNSET;

            for (let i = 0; i < fn.params.length; i++) {
              const pName = fn.params[i];
              if (i < posArgs.length) {
                localVars[pName] = posArgs[i];
              } else if (pName in kwArgs) {
                localVars[pName] = kwArgs[pName];
              } else if (pName in fn.defaults) {
                localVars[pName] = evalExpr(fn.defaults[pName], fn.env);
              } else {
                throw new PyError(
                  "TypeError",
                  `${fn.name}() missing required positional argument: '${pName}'`,
                  node.line
                );
              }
            }

            if (posArgs.length > fn.params.length) {
              throw new PyError(
                "TypeError",
                `${fn.name}() takes ${fn.params.length} positional argument(s) but ${posArgs.length} were given`,
                node.line
              );
            }

            const fnEnv = {
              name: `${fn.name}()`,
              vars: localVars,
              parent: fn.env,
              globals: fn.isGlobalNames,
              locals: fn.localNames,
            };

            scopeEvents.push({
              type: "enter",
              func: fn.name,
              line: node.line,
              localVars: snapshotVars(localVars),
              globalVars: snapshotVars(globalFrame),
            });

            let retVal = null;
            try {
              execBlock(fn.body, fnEnv);
            } catch (sig) {
              if (sig instanceof ReturnSignal) {
                retVal = sig.value;
              } else {
                scopeEvents.push({
                  type: "exit",
                  func: fn.name,
                  line: node.line,
                  localVars: snapshotVars(localVars),
                  globalVars: snapshotVars(globalFrame),
                });
                throw sig;
              }
            }

            scopeEvents.push({
              type: "exit",
              func: fn.name,
              line: node.line,
              destroyedLocals: [...fn.localNames].filter((n) => localVars[n] !== UNSET),
              localVars: snapshotVars(localVars),
              globalVars: snapshotVars(globalFrame),
            });

            return retVal;
          }

          throw new PyError("TypeError", `object is not callable`, node.line);
        }
        default:
          throw new PyError("SyntaxError", `unsupported expression ${node.kind}`, node.line);
      }
    }

    function execBlock(stmts, env) {
      for (const stmt of stmts) {
        steps++;
        if (steps > MAX_STEPS) {
          throw new PyError("RuntimeError", "Execution stopped (exceeded maximum step limit — check for infinite loop)", stmt.line);
        }
        execStmt(stmt, env);
      }
    }

    function execStmt(stmt, env) {
      switch (stmt.kind) {
        case "Pass":
        case "Global":
          return;
        case "Break":
          throw new BreakSignal();
        case "Continue":
          throw new ContinueSignal();
        case "Return":
          throw new ReturnSignal(stmt.value ? evalExpr(stmt.value, env) : null);
        case "ExprStmt":
          evalExpr(stmt.expr, env);
          return;
        case "Assign": {
          const val = evalExpr(stmt.value, env);
          assignTarget(stmt.target, val, env, stmt.line);
          return;
        }
        case "AugAssign": {
          const cur = evalExpr(stmt.target, env);
          const rhs = evalExpr(stmt.value, env);
          const baseOp = stmt.op.slice(0, -1);
          const updated = applyBinOp(baseOp, cur, rhs, stmt.line);
          assignTarget(stmt.target, updated, env, stmt.line);
          return;
        }
        case "Def": {
          const info = collectFunctionScopeInfo(stmt.params, stmt.body);
          const fnObj = new PyFunction(
            stmt.name,
            stmt.params,
            stmt.defaults,
            stmt.body,
            env,
            info.globals,
            info.locals,
            stmt.line
          );
          assignVar(stmt.name, fnObj, env, stmt.line);
          return;
        }
        case "If": {
          for (const br of stmt.branches) {
            if (isTruthy(evalExpr(br.cond, env))) {
              execBlock(br.body, env);
              return;
            }
          }
          if (stmt.elseBody) execBlock(stmt.elseBody, env);
          return;
        }
        case "While": {
          while (isTruthy(evalExpr(stmt.cond, env))) {
            try {
              execBlock(stmt.body, env);
            } catch (sig) {
              if (sig instanceof BreakSignal) break;
              if (sig instanceof ContinueSignal) continue;
              throw sig;
            }
          }
          return;
        }
        case "For": {
          const iterable = evalExpr(stmt.iter, env);
          const items =
            typeof iterable === "string"
              ? iterable.split("")
              : iterable instanceof PyTuple
              ? iterable.items
              : Array.isArray(iterable)
              ? iterable
              : Object.keys(iterable);
          for (const item of items) {
            if (stmt.targets.length === 1) {
              assignVar(stmt.targets[0], item, env, stmt.line);
            } else {
              const unpacked = item instanceof PyTuple ? item.items : item;
              stmt.targets.forEach((tName, idx) => assignVar(tName, unpacked[idx], env, stmt.line));
            }
            try {
              execBlock(stmt.body, env);
            } catch (sig) {
              if (sig instanceof BreakSignal) break;
              if (sig instanceof ContinueSignal) continue;
              throw sig;
            }
          }
          return;
        }
        default:
          throw new PyError("SyntaxError", `unsupported statement ${stmt.kind}`, stmt.line);
      }
    }

    try {
      const tokens = tokenize(source);
      const parser = new Parser(tokens);
      const ast = parser.parseProgram();
      execBlock(ast, rootEnv);
      return {
        ok: true,
        output: output.join(""),
        error: null,
        globals: snapshotVars(globalFrame),
        scopeEvents,
      };
    } catch (err) {
      if (err instanceof PyError) {
        return {
          ok: false,
          output: output.join(""),
          error: {
            type: err.pyType,
            message: err.pyMessage,
            line: err.line,
            formatted: `Line ${err.line}: ${err.pyType}: ${err.pyMessage}`,
          },
          globals: snapshotVars(globalFrame),
          scopeEvents,
        };
      }
      return {
        ok: false,
        output: output.join(""),
        error: {
          type: "Error",
          message: err.message || String(err),
          line: 1,
          formatted: err.message || String(err),
        },
        globals: snapshotVars(globalFrame),
        scopeEvents,
      };
    }
  }

  globalScope.PyScopeRunner = {
    run: runPython,
  };
})(typeof window !== "undefined" ? window : globalThis);
