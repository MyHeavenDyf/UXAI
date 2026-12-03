#!/usr/bin/env bun
// @bun
import { createRequire } from "node:module";
var __create = Object.create;
var __getProtoOf = Object.getPrototypeOf;
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
function __accessProp(key) {
  return this[key];
}
var __toESMCache_node;
var __toESMCache_esm;
var __toESM = (mod, isNodeMode, target) => {
  var canCache = mod != null && typeof mod === "object";
  if (canCache) {
    var cache = isNodeMode ? __toESMCache_node ??= new WeakMap : __toESMCache_esm ??= new WeakMap;
    var cached = cache.get(mod);
    if (cached)
      return cached;
  }
  target = mod != null ? __create(__getProtoOf(mod)) : {};
  const to = isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target;
  for (let key of __getOwnPropNames(mod))
    if (!__hasOwnProp.call(to, key))
      __defProp(to, key, {
        get: __accessProp.bind(mod, key),
        enumerable: true
      });
  if (canCache)
    cache.set(mod, to);
  return to;
};
var __commonJS = (cb, mod) => () => (mod || cb((mod = { exports: {} }).exports, mod), mod.exports);
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};
var __esm = (fn, res) => () => (fn && (res = fn(fn = 0)), res);
var __require = /* @__PURE__ */ createRequire(import.meta.url);
// node_modules/ajv/dist/compile/codegen/code.js
var require_code = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.regexpCode = exports.getEsmExportName = exports.getProperty = exports.safeStringify = exports.stringify = exports.strConcat = exports.addCodeArg = exports.str = exports._ = exports.nil = exports._Code = exports.Name = exports.IDENTIFIER = exports._CodeOrName = undefined;

  class _CodeOrName {
  }
  exports._CodeOrName = _CodeOrName;
  exports.IDENTIFIER = /^[a-z$_][a-z$_0-9]*$/i;

  class Name extends _CodeOrName {
    constructor(s) {
      super();
      if (!exports.IDENTIFIER.test(s))
        throw new Error("CodeGen: name must be a valid identifier");
      this.str = s;
    }
    toString() {
      return this.str;
    }
    emptyStr() {
      return false;
    }
    get names() {
      return { [this.str]: 1 };
    }
  }
  exports.Name = Name;

  class _Code extends _CodeOrName {
    constructor(code) {
      super();
      this._items = typeof code === "string" ? [code] : code;
    }
    toString() {
      return this.str;
    }
    emptyStr() {
      if (this._items.length > 1)
        return false;
      const item = this._items[0];
      return item === "" || item === '""';
    }
    get str() {
      var _a;
      return (_a = this._str) !== null && _a !== undefined ? _a : this._str = this._items.reduce((s, c) => `${s}${c}`, "");
    }
    get names() {
      var _a;
      return (_a = this._names) !== null && _a !== undefined ? _a : this._names = this._items.reduce((names, c) => {
        if (c instanceof Name)
          names[c.str] = (names[c.str] || 0) + 1;
        return names;
      }, {});
    }
  }
  exports._Code = _Code;
  exports.nil = new _Code("");
  function _(strs, ...args) {
    const code = [strs[0]];
    let i = 0;
    while (i < args.length) {
      addCodeArg(code, args[i]);
      code.push(strs[++i]);
    }
    return new _Code(code);
  }
  exports._ = _;
  var plus = new _Code("+");
  function str(strs, ...args) {
    const expr = [safeStringify(strs[0])];
    let i = 0;
    while (i < args.length) {
      expr.push(plus);
      addCodeArg(expr, args[i]);
      expr.push(plus, safeStringify(strs[++i]));
    }
    optimize(expr);
    return new _Code(expr);
  }
  exports.str = str;
  function addCodeArg(code, arg) {
    if (arg instanceof _Code)
      code.push(...arg._items);
    else if (arg instanceof Name)
      code.push(arg);
    else
      code.push(interpolate(arg));
  }
  exports.addCodeArg = addCodeArg;
  function optimize(expr) {
    let i = 1;
    while (i < expr.length - 1) {
      if (expr[i] === plus) {
        const res = mergeExprItems(expr[i - 1], expr[i + 1]);
        if (res !== undefined) {
          expr.splice(i - 1, 3, res);
          continue;
        }
        expr[i++] = "+";
      }
      i++;
    }
  }
  function mergeExprItems(a, b) {
    if (b === '""')
      return a;
    if (a === '""')
      return b;
    if (typeof a == "string") {
      if (b instanceof Name || a[a.length - 1] !== '"')
        return;
      if (typeof b != "string")
        return `${a.slice(0, -1)}${b}"`;
      if (b[0] === '"')
        return a.slice(0, -1) + b.slice(1);
      return;
    }
    if (typeof b == "string" && b[0] === '"' && !(a instanceof Name))
      return `"${a}${b.slice(1)}`;
    return;
  }
  function strConcat(c1, c2) {
    return c2.emptyStr() ? c1 : c1.emptyStr() ? c2 : str`${c1}${c2}`;
  }
  exports.strConcat = strConcat;
  function interpolate(x) {
    return typeof x == "number" || typeof x == "boolean" || x === null ? x : safeStringify(Array.isArray(x) ? x.join(",") : x);
  }
  function stringify(x) {
    return new _Code(safeStringify(x));
  }
  exports.stringify = stringify;
  function safeStringify(x) {
    return JSON.stringify(x).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  }
  exports.safeStringify = safeStringify;
  function getProperty(key) {
    return typeof key == "string" && exports.IDENTIFIER.test(key) ? new _Code(`.${key}`) : _`[${key}]`;
  }
  exports.getProperty = getProperty;
  function getEsmExportName(key) {
    if (typeof key == "string" && exports.IDENTIFIER.test(key)) {
      return new _Code(`${key}`);
    }
    throw new Error(`CodeGen: invalid export name: ${key}, use explicit $id name mapping`);
  }
  exports.getEsmExportName = getEsmExportName;
  function regexpCode(rx) {
    return new _Code(rx.toString());
  }
  exports.regexpCode = regexpCode;
});

// node_modules/ajv/dist/compile/codegen/scope.js
var require_scope = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.ValueScope = exports.ValueScopeName = exports.Scope = exports.varKinds = exports.UsedValueState = undefined;
  var code_1 = require_code();

  class ValueError extends Error {
    constructor(name) {
      super(`CodeGen: "code" for ${name} not defined`);
      this.value = name.value;
    }
  }
  var UsedValueState;
  (function(UsedValueState2) {
    UsedValueState2[UsedValueState2["Started"] = 0] = "Started";
    UsedValueState2[UsedValueState2["Completed"] = 1] = "Completed";
  })(UsedValueState || (exports.UsedValueState = UsedValueState = {}));
  exports.varKinds = {
    const: new code_1.Name("const"),
    let: new code_1.Name("let"),
    var: new code_1.Name("var")
  };

  class Scope {
    constructor({ prefixes, parent } = {}) {
      this._names = {};
      this._prefixes = prefixes;
      this._parent = parent;
    }
    toName(nameOrPrefix) {
      return nameOrPrefix instanceof code_1.Name ? nameOrPrefix : this.name(nameOrPrefix);
    }
    name(prefix) {
      return new code_1.Name(this._newName(prefix));
    }
    _newName(prefix) {
      const ng = this._names[prefix] || this._nameGroup(prefix);
      return `${prefix}${ng.index++}`;
    }
    _nameGroup(prefix) {
      var _a, _b;
      if (((_b = (_a = this._parent) === null || _a === undefined ? undefined : _a._prefixes) === null || _b === undefined ? undefined : _b.has(prefix)) || this._prefixes && !this._prefixes.has(prefix)) {
        throw new Error(`CodeGen: prefix "${prefix}" is not allowed in this scope`);
      }
      return this._names[prefix] = { prefix, index: 0 };
    }
  }
  exports.Scope = Scope;

  class ValueScopeName extends code_1.Name {
    constructor(prefix, nameStr) {
      super(nameStr);
      this.prefix = prefix;
    }
    setValue(value, { property, itemIndex }) {
      this.value = value;
      this.scopePath = (0, code_1._)`.${new code_1.Name(property)}[${itemIndex}]`;
    }
  }
  exports.ValueScopeName = ValueScopeName;
  var line = (0, code_1._)`\n`;

  class ValueScope extends Scope {
    constructor(opts) {
      super(opts);
      this._values = {};
      this._scope = opts.scope;
      this.opts = { ...opts, _n: opts.lines ? line : code_1.nil };
    }
    get() {
      return this._scope;
    }
    name(prefix) {
      return new ValueScopeName(prefix, this._newName(prefix));
    }
    value(nameOrPrefix, value) {
      var _a;
      if (value.ref === undefined)
        throw new Error("CodeGen: ref must be passed in value");
      const name = this.toName(nameOrPrefix);
      const { prefix } = name;
      const valueKey = (_a = value.key) !== null && _a !== undefined ? _a : value.ref;
      let vs = this._values[prefix];
      if (vs) {
        const _name = vs.get(valueKey);
        if (_name)
          return _name;
      } else {
        vs = this._values[prefix] = new Map;
      }
      vs.set(valueKey, name);
      const s = this._scope[prefix] || (this._scope[prefix] = []);
      const itemIndex = s.length;
      s[itemIndex] = value.ref;
      name.setValue(value, { property: prefix, itemIndex });
      return name;
    }
    getValue(prefix, keyOrRef) {
      const vs = this._values[prefix];
      if (!vs)
        return;
      return vs.get(keyOrRef);
    }
    scopeRefs(scopeName, values = this._values) {
      return this._reduceValues(values, (name) => {
        if (name.scopePath === undefined)
          throw new Error(`CodeGen: name "${name}" has no value`);
        return (0, code_1._)`${scopeName}${name.scopePath}`;
      });
    }
    scopeCode(values = this._values, usedValues, getCode) {
      return this._reduceValues(values, (name) => {
        if (name.value === undefined)
          throw new Error(`CodeGen: name "${name}" has no value`);
        return name.value.code;
      }, usedValues, getCode);
    }
    _reduceValues(values, valueCode, usedValues = {}, getCode) {
      let code = code_1.nil;
      for (const prefix in values) {
        const vs = values[prefix];
        if (!vs)
          continue;
        const nameSet = usedValues[prefix] = usedValues[prefix] || new Map;
        vs.forEach((name) => {
          if (nameSet.has(name))
            return;
          nameSet.set(name, UsedValueState.Started);
          let c = valueCode(name);
          if (c) {
            const def = this.opts.es5 ? exports.varKinds.var : exports.varKinds.const;
            code = (0, code_1._)`${code}${def} ${name} = ${c};${this.opts._n}`;
          } else if (c = getCode === null || getCode === undefined ? undefined : getCode(name)) {
            code = (0, code_1._)`${code}${c}${this.opts._n}`;
          } else {
            throw new ValueError(name);
          }
          nameSet.set(name, UsedValueState.Completed);
        });
      }
      return code;
    }
  }
  exports.ValueScope = ValueScope;
});

// node_modules/ajv/dist/compile/codegen/index.js
var require_codegen = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.or = exports.and = exports.not = exports.CodeGen = exports.operators = exports.varKinds = exports.ValueScopeName = exports.ValueScope = exports.Scope = exports.Name = exports.regexpCode = exports.stringify = exports.getProperty = exports.nil = exports.strConcat = exports.str = exports._ = undefined;
  var code_1 = require_code();
  var scope_1 = require_scope();
  var code_2 = require_code();
  Object.defineProperty(exports, "_", { enumerable: true, get: function() {
    return code_2._;
  } });
  Object.defineProperty(exports, "str", { enumerable: true, get: function() {
    return code_2.str;
  } });
  Object.defineProperty(exports, "strConcat", { enumerable: true, get: function() {
    return code_2.strConcat;
  } });
  Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
    return code_2.nil;
  } });
  Object.defineProperty(exports, "getProperty", { enumerable: true, get: function() {
    return code_2.getProperty;
  } });
  Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
    return code_2.stringify;
  } });
  Object.defineProperty(exports, "regexpCode", { enumerable: true, get: function() {
    return code_2.regexpCode;
  } });
  Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
    return code_2.Name;
  } });
  var scope_2 = require_scope();
  Object.defineProperty(exports, "Scope", { enumerable: true, get: function() {
    return scope_2.Scope;
  } });
  Object.defineProperty(exports, "ValueScope", { enumerable: true, get: function() {
    return scope_2.ValueScope;
  } });
  Object.defineProperty(exports, "ValueScopeName", { enumerable: true, get: function() {
    return scope_2.ValueScopeName;
  } });
  Object.defineProperty(exports, "varKinds", { enumerable: true, get: function() {
    return scope_2.varKinds;
  } });
  exports.operators = {
    GT: new code_1._Code(">"),
    GTE: new code_1._Code(">="),
    LT: new code_1._Code("<"),
    LTE: new code_1._Code("<="),
    EQ: new code_1._Code("==="),
    NEQ: new code_1._Code("!=="),
    NOT: new code_1._Code("!"),
    OR: new code_1._Code("||"),
    AND: new code_1._Code("&&"),
    ADD: new code_1._Code("+")
  };

  class Node {
    optimizeNodes() {
      return this;
    }
    optimizeNames(_names, _constants) {
      return this;
    }
  }

  class Def extends Node {
    constructor(varKind, name, rhs) {
      super();
      this.varKind = varKind;
      this.name = name;
      this.rhs = rhs;
    }
    render({ es5, _n }) {
      const varKind = es5 ? scope_1.varKinds.var : this.varKind;
      const rhs = this.rhs === undefined ? "" : ` = ${this.rhs}`;
      return `${varKind} ${this.name}${rhs};` + _n;
    }
    optimizeNames(names, constants) {
      if (!names[this.name.str])
        return;
      if (this.rhs)
        this.rhs = optimizeExpr(this.rhs, names, constants);
      return this;
    }
    get names() {
      return this.rhs instanceof code_1._CodeOrName ? this.rhs.names : {};
    }
  }

  class Assign extends Node {
    constructor(lhs, rhs, sideEffects) {
      super();
      this.lhs = lhs;
      this.rhs = rhs;
      this.sideEffects = sideEffects;
    }
    render({ _n }) {
      return `${this.lhs} = ${this.rhs};` + _n;
    }
    optimizeNames(names, constants) {
      if (this.lhs instanceof code_1.Name && !names[this.lhs.str] && !this.sideEffects)
        return;
      this.rhs = optimizeExpr(this.rhs, names, constants);
      return this;
    }
    get names() {
      const names = this.lhs instanceof code_1.Name ? {} : { ...this.lhs.names };
      return addExprNames(names, this.rhs);
    }
  }

  class AssignOp extends Assign {
    constructor(lhs, op, rhs, sideEffects) {
      super(lhs, rhs, sideEffects);
      this.op = op;
    }
    render({ _n }) {
      return `${this.lhs} ${this.op}= ${this.rhs};` + _n;
    }
  }

  class Label extends Node {
    constructor(label) {
      super();
      this.label = label;
      this.names = {};
    }
    render({ _n }) {
      return `${this.label}:` + _n;
    }
  }

  class Break extends Node {
    constructor(label) {
      super();
      this.label = label;
      this.names = {};
    }
    render({ _n }) {
      const label = this.label ? ` ${this.label}` : "";
      return `break${label};` + _n;
    }
  }

  class Throw extends Node {
    constructor(error) {
      super();
      this.error = error;
    }
    render({ _n }) {
      return `throw ${this.error};` + _n;
    }
    get names() {
      return this.error.names;
    }
  }

  class AnyCode extends Node {
    constructor(code) {
      super();
      this.code = code;
    }
    render({ _n }) {
      return `${this.code};` + _n;
    }
    optimizeNodes() {
      return `${this.code}` ? this : undefined;
    }
    optimizeNames(names, constants) {
      this.code = optimizeExpr(this.code, names, constants);
      return this;
    }
    get names() {
      return this.code instanceof code_1._CodeOrName ? this.code.names : {};
    }
  }

  class ParentNode extends Node {
    constructor(nodes = []) {
      super();
      this.nodes = nodes;
    }
    render(opts) {
      return this.nodes.reduce((code, n) => code + n.render(opts), "");
    }
    optimizeNodes() {
      const { nodes } = this;
      let i = nodes.length;
      while (i--) {
        const n = nodes[i].optimizeNodes();
        if (Array.isArray(n))
          nodes.splice(i, 1, ...n);
        else if (n)
          nodes[i] = n;
        else
          nodes.splice(i, 1);
      }
      return nodes.length > 0 ? this : undefined;
    }
    optimizeNames(names, constants) {
      const { nodes } = this;
      let i = nodes.length;
      while (i--) {
        const n = nodes[i];
        if (n.optimizeNames(names, constants))
          continue;
        subtractNames(names, n.names);
        nodes.splice(i, 1);
      }
      return nodes.length > 0 ? this : undefined;
    }
    get names() {
      return this.nodes.reduce((names, n) => addNames(names, n.names), {});
    }
  }

  class BlockNode extends ParentNode {
    render(opts) {
      return "{" + opts._n + super.render(opts) + "}" + opts._n;
    }
  }

  class Root extends ParentNode {
  }

  class Else extends BlockNode {
  }
  Else.kind = "else";

  class If extends BlockNode {
    constructor(condition, nodes) {
      super(nodes);
      this.condition = condition;
    }
    render(opts) {
      let code = `if(${this.condition})` + super.render(opts);
      if (this.else)
        code += "else " + this.else.render(opts);
      return code;
    }
    optimizeNodes() {
      super.optimizeNodes();
      const cond = this.condition;
      if (cond === true)
        return this.nodes;
      let e = this.else;
      if (e) {
        const ns = e.optimizeNodes();
        e = this.else = Array.isArray(ns) ? new Else(ns) : ns;
      }
      if (e) {
        if (cond === false)
          return e instanceof If ? e : e.nodes;
        if (this.nodes.length)
          return this;
        return new If(not(cond), e instanceof If ? [e] : e.nodes);
      }
      if (cond === false || !this.nodes.length)
        return;
      return this;
    }
    optimizeNames(names, constants) {
      var _a;
      this.else = (_a = this.else) === null || _a === undefined ? undefined : _a.optimizeNames(names, constants);
      if (!(super.optimizeNames(names, constants) || this.else))
        return;
      this.condition = optimizeExpr(this.condition, names, constants);
      return this;
    }
    get names() {
      const names = super.names;
      addExprNames(names, this.condition);
      if (this.else)
        addNames(names, this.else.names);
      return names;
    }
  }
  If.kind = "if";

  class For extends BlockNode {
  }
  For.kind = "for";

  class ForLoop extends For {
    constructor(iteration) {
      super();
      this.iteration = iteration;
    }
    render(opts) {
      return `for(${this.iteration})` + super.render(opts);
    }
    optimizeNames(names, constants) {
      if (!super.optimizeNames(names, constants))
        return;
      this.iteration = optimizeExpr(this.iteration, names, constants);
      return this;
    }
    get names() {
      return addNames(super.names, this.iteration.names);
    }
  }

  class ForRange extends For {
    constructor(varKind, name, from, to) {
      super();
      this.varKind = varKind;
      this.name = name;
      this.from = from;
      this.to = to;
    }
    render(opts) {
      const varKind = opts.es5 ? scope_1.varKinds.var : this.varKind;
      const { name, from, to } = this;
      return `for(${varKind} ${name}=${from}; ${name}<${to}; ${name}++)` + super.render(opts);
    }
    get names() {
      const names = addExprNames(super.names, this.from);
      return addExprNames(names, this.to);
    }
  }

  class ForIter extends For {
    constructor(loop, varKind, name, iterable) {
      super();
      this.loop = loop;
      this.varKind = varKind;
      this.name = name;
      this.iterable = iterable;
    }
    render(opts) {
      return `for(${this.varKind} ${this.name} ${this.loop} ${this.iterable})` + super.render(opts);
    }
    optimizeNames(names, constants) {
      if (!super.optimizeNames(names, constants))
        return;
      this.iterable = optimizeExpr(this.iterable, names, constants);
      return this;
    }
    get names() {
      return addNames(super.names, this.iterable.names);
    }
  }

  class Func extends BlockNode {
    constructor(name, args, async) {
      super();
      this.name = name;
      this.args = args;
      this.async = async;
    }
    render(opts) {
      const _async = this.async ? "async " : "";
      return `${_async}function ${this.name}(${this.args})` + super.render(opts);
    }
  }
  Func.kind = "func";

  class Return extends ParentNode {
    render(opts) {
      return "return " + super.render(opts);
    }
  }
  Return.kind = "return";

  class Try extends BlockNode {
    render(opts) {
      let code = "try" + super.render(opts);
      if (this.catch)
        code += this.catch.render(opts);
      if (this.finally)
        code += this.finally.render(opts);
      return code;
    }
    optimizeNodes() {
      var _a, _b;
      super.optimizeNodes();
      (_a = this.catch) === null || _a === undefined || _a.optimizeNodes();
      (_b = this.finally) === null || _b === undefined || _b.optimizeNodes();
      return this;
    }
    optimizeNames(names, constants) {
      var _a, _b;
      super.optimizeNames(names, constants);
      (_a = this.catch) === null || _a === undefined || _a.optimizeNames(names, constants);
      (_b = this.finally) === null || _b === undefined || _b.optimizeNames(names, constants);
      return this;
    }
    get names() {
      const names = super.names;
      if (this.catch)
        addNames(names, this.catch.names);
      if (this.finally)
        addNames(names, this.finally.names);
      return names;
    }
  }

  class Catch extends BlockNode {
    constructor(error) {
      super();
      this.error = error;
    }
    render(opts) {
      return `catch(${this.error})` + super.render(opts);
    }
  }
  Catch.kind = "catch";

  class Finally extends BlockNode {
    render(opts) {
      return "finally" + super.render(opts);
    }
  }
  Finally.kind = "finally";

  class CodeGen {
    constructor(extScope, opts = {}) {
      this._values = {};
      this._blockStarts = [];
      this._constants = {};
      this.opts = { ...opts, _n: opts.lines ? `
` : "" };
      this._extScope = extScope;
      this._scope = new scope_1.Scope({ parent: extScope });
      this._nodes = [new Root];
    }
    toString() {
      return this._root.render(this.opts);
    }
    name(prefix) {
      return this._scope.name(prefix);
    }
    scopeName(prefix) {
      return this._extScope.name(prefix);
    }
    scopeValue(prefixOrName, value) {
      const name = this._extScope.value(prefixOrName, value);
      const vs = this._values[name.prefix] || (this._values[name.prefix] = new Set);
      vs.add(name);
      return name;
    }
    getScopeValue(prefix, keyOrRef) {
      return this._extScope.getValue(prefix, keyOrRef);
    }
    scopeRefs(scopeName) {
      return this._extScope.scopeRefs(scopeName, this._values);
    }
    scopeCode() {
      return this._extScope.scopeCode(this._values);
    }
    _def(varKind, nameOrPrefix, rhs, constant) {
      const name = this._scope.toName(nameOrPrefix);
      if (rhs !== undefined && constant)
        this._constants[name.str] = rhs;
      this._leafNode(new Def(varKind, name, rhs));
      return name;
    }
    const(nameOrPrefix, rhs, _constant) {
      return this._def(scope_1.varKinds.const, nameOrPrefix, rhs, _constant);
    }
    let(nameOrPrefix, rhs, _constant) {
      return this._def(scope_1.varKinds.let, nameOrPrefix, rhs, _constant);
    }
    var(nameOrPrefix, rhs, _constant) {
      return this._def(scope_1.varKinds.var, nameOrPrefix, rhs, _constant);
    }
    assign(lhs, rhs, sideEffects) {
      return this._leafNode(new Assign(lhs, rhs, sideEffects));
    }
    add(lhs, rhs) {
      return this._leafNode(new AssignOp(lhs, exports.operators.ADD, rhs));
    }
    code(c) {
      if (typeof c == "function")
        c();
      else if (c !== code_1.nil)
        this._leafNode(new AnyCode(c));
      return this;
    }
    object(...keyValues) {
      const code = ["{"];
      for (const [key, value] of keyValues) {
        if (code.length > 1)
          code.push(",");
        code.push(key);
        if (key !== value || this.opts.es5) {
          code.push(":");
          (0, code_1.addCodeArg)(code, value);
        }
      }
      code.push("}");
      return new code_1._Code(code);
    }
    if(condition, thenBody, elseBody) {
      this._blockNode(new If(condition));
      if (thenBody && elseBody) {
        this.code(thenBody).else().code(elseBody).endIf();
      } else if (thenBody) {
        this.code(thenBody).endIf();
      } else if (elseBody) {
        throw new Error('CodeGen: "else" body without "then" body');
      }
      return this;
    }
    elseIf(condition) {
      return this._elseNode(new If(condition));
    }
    else() {
      return this._elseNode(new Else);
    }
    endIf() {
      return this._endBlockNode(If, Else);
    }
    _for(node, forBody) {
      this._blockNode(node);
      if (forBody)
        this.code(forBody).endFor();
      return this;
    }
    for(iteration, forBody) {
      return this._for(new ForLoop(iteration), forBody);
    }
    forRange(nameOrPrefix, from, to, forBody, varKind = this.opts.es5 ? scope_1.varKinds.var : scope_1.varKinds.let) {
      const name = this._scope.toName(nameOrPrefix);
      return this._for(new ForRange(varKind, name, from, to), () => forBody(name));
    }
    forOf(nameOrPrefix, iterable, forBody, varKind = scope_1.varKinds.const) {
      const name = this._scope.toName(nameOrPrefix);
      if (this.opts.es5) {
        const arr = iterable instanceof code_1.Name ? iterable : this.var("_arr", iterable);
        return this.forRange("_i", 0, (0, code_1._)`${arr}.length`, (i) => {
          this.var(name, (0, code_1._)`${arr}[${i}]`);
          forBody(name);
        });
      }
      return this._for(new ForIter("of", varKind, name, iterable), () => forBody(name));
    }
    forIn(nameOrPrefix, obj, forBody, varKind = this.opts.es5 ? scope_1.varKinds.var : scope_1.varKinds.const) {
      if (this.opts.ownProperties) {
        return this.forOf(nameOrPrefix, (0, code_1._)`Object.keys(${obj})`, forBody);
      }
      const name = this._scope.toName(nameOrPrefix);
      return this._for(new ForIter("in", varKind, name, obj), () => forBody(name));
    }
    endFor() {
      return this._endBlockNode(For);
    }
    label(label) {
      return this._leafNode(new Label(label));
    }
    break(label) {
      return this._leafNode(new Break(label));
    }
    return(value) {
      const node = new Return;
      this._blockNode(node);
      this.code(value);
      if (node.nodes.length !== 1)
        throw new Error('CodeGen: "return" should have one node');
      return this._endBlockNode(Return);
    }
    try(tryBody, catchCode, finallyCode) {
      if (!catchCode && !finallyCode)
        throw new Error('CodeGen: "try" without "catch" and "finally"');
      const node = new Try;
      this._blockNode(node);
      this.code(tryBody);
      if (catchCode) {
        const error = this.name("e");
        this._currNode = node.catch = new Catch(error);
        catchCode(error);
      }
      if (finallyCode) {
        this._currNode = node.finally = new Finally;
        this.code(finallyCode);
      }
      return this._endBlockNode(Catch, Finally);
    }
    throw(error) {
      return this._leafNode(new Throw(error));
    }
    block(body, nodeCount) {
      this._blockStarts.push(this._nodes.length);
      if (body)
        this.code(body).endBlock(nodeCount);
      return this;
    }
    endBlock(nodeCount) {
      const len = this._blockStarts.pop();
      if (len === undefined)
        throw new Error("CodeGen: not in self-balancing block");
      const toClose = this._nodes.length - len;
      if (toClose < 0 || nodeCount !== undefined && toClose !== nodeCount) {
        throw new Error(`CodeGen: wrong number of nodes: ${toClose} vs ${nodeCount} expected`);
      }
      this._nodes.length = len;
      return this;
    }
    func(name, args = code_1.nil, async, funcBody) {
      this._blockNode(new Func(name, args, async));
      if (funcBody)
        this.code(funcBody).endFunc();
      return this;
    }
    endFunc() {
      return this._endBlockNode(Func);
    }
    optimize(n = 1) {
      while (n-- > 0) {
        this._root.optimizeNodes();
        this._root.optimizeNames(this._root.names, this._constants);
      }
    }
    _leafNode(node) {
      this._currNode.nodes.push(node);
      return this;
    }
    _blockNode(node) {
      this._currNode.nodes.push(node);
      this._nodes.push(node);
    }
    _endBlockNode(N1, N2) {
      const n = this._currNode;
      if (n instanceof N1 || N2 && n instanceof N2) {
        this._nodes.pop();
        return this;
      }
      throw new Error(`CodeGen: not in block "${N2 ? `${N1.kind}/${N2.kind}` : N1.kind}"`);
    }
    _elseNode(node) {
      const n = this._currNode;
      if (!(n instanceof If)) {
        throw new Error('CodeGen: "else" without "if"');
      }
      this._currNode = n.else = node;
      return this;
    }
    get _root() {
      return this._nodes[0];
    }
    get _currNode() {
      const ns = this._nodes;
      return ns[ns.length - 1];
    }
    set _currNode(node) {
      const ns = this._nodes;
      ns[ns.length - 1] = node;
    }
  }
  exports.CodeGen = CodeGen;
  function addNames(names, from) {
    for (const n in from)
      names[n] = (names[n] || 0) + (from[n] || 0);
    return names;
  }
  function addExprNames(names, from) {
    return from instanceof code_1._CodeOrName ? addNames(names, from.names) : names;
  }
  function optimizeExpr(expr, names, constants) {
    if (expr instanceof code_1.Name)
      return replaceName(expr);
    if (!canOptimize(expr))
      return expr;
    return new code_1._Code(expr._items.reduce((items, c) => {
      if (c instanceof code_1.Name)
        c = replaceName(c);
      if (c instanceof code_1._Code)
        items.push(...c._items);
      else
        items.push(c);
      return items;
    }, []));
    function replaceName(n) {
      const c = constants[n.str];
      if (c === undefined || names[n.str] !== 1)
        return n;
      delete names[n.str];
      return c;
    }
    function canOptimize(e) {
      return e instanceof code_1._Code && e._items.some((c) => c instanceof code_1.Name && names[c.str] === 1 && constants[c.str] !== undefined);
    }
  }
  function subtractNames(names, from) {
    for (const n in from)
      names[n] = (names[n] || 0) - (from[n] || 0);
  }
  function not(x) {
    return typeof x == "boolean" || typeof x == "number" || x === null ? !x : (0, code_1._)`!${par(x)}`;
  }
  exports.not = not;
  var andCode = mappend(exports.operators.AND);
  function and(...args) {
    return args.reduce(andCode);
  }
  exports.and = and;
  var orCode = mappend(exports.operators.OR);
  function or(...args) {
    return args.reduce(orCode);
  }
  exports.or = or;
  function mappend(op) {
    return (x, y) => x === code_1.nil ? y : y === code_1.nil ? x : (0, code_1._)`${par(x)} ${op} ${par(y)}`;
  }
  function par(x) {
    return x instanceof code_1.Name ? x : (0, code_1._)`(${x})`;
  }
});

// node_modules/ajv/dist/compile/util.js
var require_util = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.checkStrictMode = exports.getErrorPath = exports.Type = exports.useFunc = exports.setEvaluated = exports.evaluatedPropsToName = exports.mergeEvaluated = exports.eachItem = exports.unescapeJsonPointer = exports.escapeJsonPointer = exports.escapeFragment = exports.unescapeFragment = exports.schemaRefOrVal = exports.schemaHasRulesButRef = exports.schemaHasRules = exports.checkUnknownRules = exports.alwaysValidSchema = exports.toHash = undefined;
  var codegen_1 = require_codegen();
  var code_1 = require_code();
  function toHash(arr) {
    const hash = {};
    for (const item of arr)
      hash[item] = true;
    return hash;
  }
  exports.toHash = toHash;
  function alwaysValidSchema(it, schema) {
    if (typeof schema == "boolean")
      return schema;
    if (Object.keys(schema).length === 0)
      return true;
    checkUnknownRules(it, schema);
    return !schemaHasRules(schema, it.self.RULES.all);
  }
  exports.alwaysValidSchema = alwaysValidSchema;
  function checkUnknownRules(it, schema = it.schema) {
    const { opts, self } = it;
    if (!opts.strictSchema)
      return;
    if (typeof schema === "boolean")
      return;
    const rules = self.RULES.keywords;
    for (const key in schema) {
      if (!rules[key])
        checkStrictMode(it, `unknown keyword: "${key}"`);
    }
  }
  exports.checkUnknownRules = checkUnknownRules;
  function schemaHasRules(schema, rules) {
    if (typeof schema == "boolean")
      return !schema;
    for (const key in schema)
      if (rules[key])
        return true;
    return false;
  }
  exports.schemaHasRules = schemaHasRules;
  function schemaHasRulesButRef(schema, RULES) {
    if (typeof schema == "boolean")
      return !schema;
    for (const key in schema)
      if (key !== "$ref" && RULES.all[key])
        return true;
    return false;
  }
  exports.schemaHasRulesButRef = schemaHasRulesButRef;
  function schemaRefOrVal({ topSchemaRef, schemaPath }, schema, keyword, $data) {
    if (!$data) {
      if (typeof schema == "number" || typeof schema == "boolean")
        return schema;
      if (typeof schema == "string")
        return (0, codegen_1._)`${schema}`;
    }
    return (0, codegen_1._)`${topSchemaRef}${schemaPath}${(0, codegen_1.getProperty)(keyword)}`;
  }
  exports.schemaRefOrVal = schemaRefOrVal;
  function unescapeFragment(str) {
    return unescapeJsonPointer(decodeURIComponent(str));
  }
  exports.unescapeFragment = unescapeFragment;
  function escapeFragment(str) {
    return encodeURIComponent(escapeJsonPointer(str));
  }
  exports.escapeFragment = escapeFragment;
  function escapeJsonPointer(str) {
    if (typeof str == "number")
      return `${str}`;
    return str.replace(/~/g, "~0").replace(/\//g, "~1");
  }
  exports.escapeJsonPointer = escapeJsonPointer;
  function unescapeJsonPointer(str) {
    return str.replace(/~1/g, "/").replace(/~0/g, "~");
  }
  exports.unescapeJsonPointer = unescapeJsonPointer;
  function eachItem(xs, f) {
    if (Array.isArray(xs)) {
      for (const x of xs)
        f(x);
    } else {
      f(xs);
    }
  }
  exports.eachItem = eachItem;
  function makeMergeEvaluated({ mergeNames, mergeToName, mergeValues, resultToName }) {
    return (gen, from, to, toName) => {
      const res = to === undefined ? from : to instanceof codegen_1.Name ? (from instanceof codegen_1.Name ? mergeNames(gen, from, to) : mergeToName(gen, from, to), to) : from instanceof codegen_1.Name ? (mergeToName(gen, to, from), from) : mergeValues(from, to);
      return toName === codegen_1.Name && !(res instanceof codegen_1.Name) ? resultToName(gen, res) : res;
    };
  }
  exports.mergeEvaluated = {
    props: makeMergeEvaluated({
      mergeNames: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true && ${from} !== undefined`, () => {
        gen.if((0, codegen_1._)`${from} === true`, () => gen.assign(to, true), () => gen.assign(to, (0, codegen_1._)`${to} || {}`).code((0, codegen_1._)`Object.assign(${to}, ${from})`));
      }),
      mergeToName: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true`, () => {
        if (from === true) {
          gen.assign(to, true);
        } else {
          gen.assign(to, (0, codegen_1._)`${to} || {}`);
          setEvaluated(gen, to, from);
        }
      }),
      mergeValues: (from, to) => from === true ? true : { ...from, ...to },
      resultToName: evaluatedPropsToName
    }),
    items: makeMergeEvaluated({
      mergeNames: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true && ${from} !== undefined`, () => gen.assign(to, (0, codegen_1._)`${from} === true ? true : ${to} > ${from} ? ${to} : ${from}`)),
      mergeToName: (gen, from, to) => gen.if((0, codegen_1._)`${to} !== true`, () => gen.assign(to, from === true ? true : (0, codegen_1._)`${to} > ${from} ? ${to} : ${from}`)),
      mergeValues: (from, to) => from === true ? true : Math.max(from, to),
      resultToName: (gen, items) => gen.var("items", items)
    })
  };
  function evaluatedPropsToName(gen, ps) {
    if (ps === true)
      return gen.var("props", true);
    const props = gen.var("props", (0, codegen_1._)`{}`);
    if (ps !== undefined)
      setEvaluated(gen, props, ps);
    return props;
  }
  exports.evaluatedPropsToName = evaluatedPropsToName;
  function setEvaluated(gen, props, ps) {
    Object.keys(ps).forEach((p) => gen.assign((0, codegen_1._)`${props}${(0, codegen_1.getProperty)(p)}`, true));
  }
  exports.setEvaluated = setEvaluated;
  var snippets = {};
  function useFunc(gen, f) {
    return gen.scopeValue("func", {
      ref: f,
      code: snippets[f.code] || (snippets[f.code] = new code_1._Code(f.code))
    });
  }
  exports.useFunc = useFunc;
  var Type;
  (function(Type2) {
    Type2[Type2["Num"] = 0] = "Num";
    Type2[Type2["Str"] = 1] = "Str";
  })(Type || (exports.Type = Type = {}));
  function getErrorPath(dataProp, dataPropType, jsPropertySyntax) {
    if (dataProp instanceof codegen_1.Name) {
      const isNumber = dataPropType === Type.Num;
      return jsPropertySyntax ? isNumber ? (0, codegen_1._)`"[" + ${dataProp} + "]"` : (0, codegen_1._)`"['" + ${dataProp} + "']"` : isNumber ? (0, codegen_1._)`"/" + ${dataProp}` : (0, codegen_1._)`"/" + ${dataProp}.replace(/~/g, "~0").replace(/\\//g, "~1")`;
    }
    return jsPropertySyntax ? (0, codegen_1.getProperty)(dataProp).toString() : "/" + escapeJsonPointer(dataProp);
  }
  exports.getErrorPath = getErrorPath;
  function checkStrictMode(it, msg, mode = it.opts.strictSchema) {
    if (!mode)
      return;
    msg = `strict mode: ${msg}`;
    if (mode === true)
      throw new Error(msg);
    it.self.logger.warn(msg);
  }
  exports.checkStrictMode = checkStrictMode;
});

// node_modules/ajv/dist/compile/names.js
var require_names = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var names = {
    data: new codegen_1.Name("data"),
    valCxt: new codegen_1.Name("valCxt"),
    instancePath: new codegen_1.Name("instancePath"),
    parentData: new codegen_1.Name("parentData"),
    parentDataProperty: new codegen_1.Name("parentDataProperty"),
    rootData: new codegen_1.Name("rootData"),
    dynamicAnchors: new codegen_1.Name("dynamicAnchors"),
    vErrors: new codegen_1.Name("vErrors"),
    errors: new codegen_1.Name("errors"),
    this: new codegen_1.Name("this"),
    self: new codegen_1.Name("self"),
    scope: new codegen_1.Name("scope"),
    json: new codegen_1.Name("json"),
    jsonPos: new codegen_1.Name("jsonPos"),
    jsonLen: new codegen_1.Name("jsonLen"),
    jsonPart: new codegen_1.Name("jsonPart")
  };
  exports.default = names;
});

// node_modules/ajv/dist/compile/errors.js
var require_errors = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.extendErrors = exports.resetErrorsCount = exports.reportExtraError = exports.reportError = exports.keyword$DataError = exports.keywordError = undefined;
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var names_1 = require_names();
  exports.keywordError = {
    message: ({ keyword }) => (0, codegen_1.str)`must pass "${keyword}" keyword validation`
  };
  exports.keyword$DataError = {
    message: ({ keyword, schemaType }) => schemaType ? (0, codegen_1.str)`"${keyword}" keyword must be ${schemaType} ($data)` : (0, codegen_1.str)`"${keyword}" keyword is invalid ($data)`
  };
  function reportError(cxt, error = exports.keywordError, errorPaths, overrideAllErrors) {
    const { it } = cxt;
    const { gen, compositeRule, allErrors } = it;
    const errObj = errorObjectCode(cxt, error, errorPaths);
    if (overrideAllErrors !== null && overrideAllErrors !== undefined ? overrideAllErrors : compositeRule || allErrors) {
      addError(gen, errObj);
    } else {
      returnErrors(it, (0, codegen_1._)`[${errObj}]`);
    }
  }
  exports.reportError = reportError;
  function reportExtraError(cxt, error = exports.keywordError, errorPaths) {
    const { it } = cxt;
    const { gen, compositeRule, allErrors } = it;
    const errObj = errorObjectCode(cxt, error, errorPaths);
    addError(gen, errObj);
    if (!(compositeRule || allErrors)) {
      returnErrors(it, names_1.default.vErrors);
    }
  }
  exports.reportExtraError = reportExtraError;
  function resetErrorsCount(gen, errsCount) {
    gen.assign(names_1.default.errors, errsCount);
    gen.if((0, codegen_1._)`${names_1.default.vErrors} !== null`, () => gen.if(errsCount, () => gen.assign((0, codegen_1._)`${names_1.default.vErrors}.length`, errsCount), () => gen.assign(names_1.default.vErrors, null)));
  }
  exports.resetErrorsCount = resetErrorsCount;
  function extendErrors({ gen, keyword, schemaValue, data, errsCount, it }) {
    if (errsCount === undefined)
      throw new Error("ajv implementation error");
    const err = gen.name("err");
    gen.forRange("i", errsCount, names_1.default.errors, (i) => {
      gen.const(err, (0, codegen_1._)`${names_1.default.vErrors}[${i}]`);
      gen.if((0, codegen_1._)`${err}.instancePath === undefined`, () => gen.assign((0, codegen_1._)`${err}.instancePath`, (0, codegen_1.strConcat)(names_1.default.instancePath, it.errorPath)));
      gen.assign((0, codegen_1._)`${err}.schemaPath`, (0, codegen_1.str)`${it.errSchemaPath}/${keyword}`);
      if (it.opts.verbose) {
        gen.assign((0, codegen_1._)`${err}.schema`, schemaValue);
        gen.assign((0, codegen_1._)`${err}.data`, data);
      }
    });
  }
  exports.extendErrors = extendErrors;
  function addError(gen, errObj) {
    const err = gen.const("err", errObj);
    gen.if((0, codegen_1._)`${names_1.default.vErrors} === null`, () => gen.assign(names_1.default.vErrors, (0, codegen_1._)`[${err}]`), (0, codegen_1._)`${names_1.default.vErrors}.push(${err})`);
    gen.code((0, codegen_1._)`${names_1.default.errors}++`);
  }
  function returnErrors(it, errs) {
    const { gen, validateName, schemaEnv } = it;
    if (schemaEnv.$async) {
      gen.throw((0, codegen_1._)`new ${it.ValidationError}(${errs})`);
    } else {
      gen.assign((0, codegen_1._)`${validateName}.errors`, errs);
      gen.return(false);
    }
  }
  var E = {
    keyword: new codegen_1.Name("keyword"),
    schemaPath: new codegen_1.Name("schemaPath"),
    params: new codegen_1.Name("params"),
    propertyName: new codegen_1.Name("propertyName"),
    message: new codegen_1.Name("message"),
    schema: new codegen_1.Name("schema"),
    parentSchema: new codegen_1.Name("parentSchema")
  };
  function errorObjectCode(cxt, error, errorPaths) {
    const { createErrors } = cxt.it;
    if (createErrors === false)
      return (0, codegen_1._)`{}`;
    return errorObject(cxt, error, errorPaths);
  }
  function errorObject(cxt, error, errorPaths = {}) {
    const { gen, it } = cxt;
    const keyValues = [
      errorInstancePath(it, errorPaths),
      errorSchemaPath(cxt, errorPaths)
    ];
    extraErrorProps(cxt, error, keyValues);
    return gen.object(...keyValues);
  }
  function errorInstancePath({ errorPath }, { instancePath }) {
    const instPath = instancePath ? (0, codegen_1.str)`${errorPath}${(0, util_1.getErrorPath)(instancePath, util_1.Type.Str)}` : errorPath;
    return [names_1.default.instancePath, (0, codegen_1.strConcat)(names_1.default.instancePath, instPath)];
  }
  function errorSchemaPath({ keyword, it: { errSchemaPath } }, { schemaPath, parentSchema }) {
    let schPath = parentSchema ? errSchemaPath : (0, codegen_1.str)`${errSchemaPath}/${keyword}`;
    if (schemaPath) {
      schPath = (0, codegen_1.str)`${schPath}${(0, util_1.getErrorPath)(schemaPath, util_1.Type.Str)}`;
    }
    return [E.schemaPath, schPath];
  }
  function extraErrorProps(cxt, { params, message }, keyValues) {
    const { keyword, data, schemaValue, it } = cxt;
    const { opts, propertyName, topSchemaRef, schemaPath } = it;
    keyValues.push([E.keyword, keyword], [E.params, typeof params == "function" ? params(cxt) : params || (0, codegen_1._)`{}`]);
    if (opts.messages) {
      keyValues.push([E.message, typeof message == "function" ? message(cxt) : message]);
    }
    if (opts.verbose) {
      keyValues.push([E.schema, schemaValue], [E.parentSchema, (0, codegen_1._)`${topSchemaRef}${schemaPath}`], [names_1.default.data, data]);
    }
    if (propertyName)
      keyValues.push([E.propertyName, propertyName]);
  }
});

// node_modules/ajv/dist/compile/validate/boolSchema.js
var require_boolSchema = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.boolOrEmptySchema = exports.topBoolOrEmptySchema = undefined;
  var errors_1 = require_errors();
  var codegen_1 = require_codegen();
  var names_1 = require_names();
  var boolError = {
    message: "boolean schema is false"
  };
  function topBoolOrEmptySchema(it) {
    const { gen, schema, validateName } = it;
    if (schema === false) {
      falseSchemaError(it, false);
    } else if (typeof schema == "object" && schema.$async === true) {
      gen.return(names_1.default.data);
    } else {
      gen.assign((0, codegen_1._)`${validateName}.errors`, null);
      gen.return(true);
    }
  }
  exports.topBoolOrEmptySchema = topBoolOrEmptySchema;
  function boolOrEmptySchema(it, valid) {
    const { gen, schema } = it;
    if (schema === false) {
      gen.var(valid, false);
      falseSchemaError(it);
    } else {
      gen.var(valid, true);
    }
  }
  exports.boolOrEmptySchema = boolOrEmptySchema;
  function falseSchemaError(it, overrideAllErrors) {
    const { gen, data } = it;
    const cxt = {
      gen,
      keyword: "false schema",
      data,
      schema: false,
      schemaCode: false,
      schemaValue: false,
      params: {},
      it
    };
    (0, errors_1.reportError)(cxt, boolError, undefined, overrideAllErrors);
  }
});

// node_modules/ajv/dist/compile/rules.js
var require_rules = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.getRules = exports.isJSONType = undefined;
  var _jsonTypes = ["string", "number", "integer", "boolean", "null", "object", "array"];
  var jsonTypes = new Set(_jsonTypes);
  function isJSONType(x) {
    return typeof x == "string" && jsonTypes.has(x);
  }
  exports.isJSONType = isJSONType;
  function getRules() {
    const groups = {
      number: { type: "number", rules: [] },
      string: { type: "string", rules: [] },
      array: { type: "array", rules: [] },
      object: { type: "object", rules: [] }
    };
    return {
      types: { ...groups, integer: true, boolean: true, null: true },
      rules: [{ rules: [] }, groups.number, groups.string, groups.array, groups.object],
      post: { rules: [] },
      all: {},
      keywords: {}
    };
  }
  exports.getRules = getRules;
});

// node_modules/ajv/dist/compile/validate/applicability.js
var require_applicability = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.shouldUseRule = exports.shouldUseGroup = exports.schemaHasRulesForType = undefined;
  function schemaHasRulesForType({ schema, self }, type) {
    const group = self.RULES.types[type];
    return group && group !== true && shouldUseGroup(schema, group);
  }
  exports.schemaHasRulesForType = schemaHasRulesForType;
  function shouldUseGroup(schema, group) {
    return group.rules.some((rule) => shouldUseRule(schema, rule));
  }
  exports.shouldUseGroup = shouldUseGroup;
  function shouldUseRule(schema, rule) {
    var _a;
    return schema[rule.keyword] !== undefined || ((_a = rule.definition.implements) === null || _a === undefined ? undefined : _a.some((kwd) => schema[kwd] !== undefined));
  }
  exports.shouldUseRule = shouldUseRule;
});

// node_modules/ajv/dist/compile/validate/dataType.js
var require_dataType = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.reportTypeError = exports.checkDataTypes = exports.checkDataType = exports.coerceAndCheckDataType = exports.getJSONTypes = exports.getSchemaTypes = exports.DataType = undefined;
  var rules_1 = require_rules();
  var applicability_1 = require_applicability();
  var errors_1 = require_errors();
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var DataType;
  (function(DataType2) {
    DataType2[DataType2["Correct"] = 0] = "Correct";
    DataType2[DataType2["Wrong"] = 1] = "Wrong";
  })(DataType || (exports.DataType = DataType = {}));
  function getSchemaTypes(schema) {
    const types = getJSONTypes(schema.type);
    const hasNull = types.includes("null");
    if (hasNull) {
      if (schema.nullable === false)
        throw new Error("type: null contradicts nullable: false");
    } else {
      if (!types.length && schema.nullable !== undefined) {
        throw new Error('"nullable" cannot be used without "type"');
      }
      if (schema.nullable === true)
        types.push("null");
    }
    return types;
  }
  exports.getSchemaTypes = getSchemaTypes;
  function getJSONTypes(ts) {
    const types = Array.isArray(ts) ? ts : ts ? [ts] : [];
    if (types.every(rules_1.isJSONType))
      return types;
    throw new Error("type must be JSONType or JSONType[]: " + types.join(","));
  }
  exports.getJSONTypes = getJSONTypes;
  function coerceAndCheckDataType(it, types) {
    const { gen, data, opts } = it;
    const coerceTo = coerceToTypes(types, opts.coerceTypes);
    const checkTypes = types.length > 0 && !(coerceTo.length === 0 && types.length === 1 && (0, applicability_1.schemaHasRulesForType)(it, types[0]));
    if (checkTypes) {
      const wrongType = checkDataTypes(types, data, opts.strictNumbers, DataType.Wrong);
      gen.if(wrongType, () => {
        if (coerceTo.length)
          coerceData(it, types, coerceTo);
        else
          reportTypeError(it);
      });
    }
    return checkTypes;
  }
  exports.coerceAndCheckDataType = coerceAndCheckDataType;
  var COERCIBLE = new Set(["string", "number", "integer", "boolean", "null"]);
  function coerceToTypes(types, coerceTypes) {
    return coerceTypes ? types.filter((t) => COERCIBLE.has(t) || coerceTypes === "array" && t === "array") : [];
  }
  function coerceData(it, types, coerceTo) {
    const { gen, data, opts } = it;
    const dataType = gen.let("dataType", (0, codegen_1._)`typeof ${data}`);
    const coerced = gen.let("coerced", (0, codegen_1._)`undefined`);
    if (opts.coerceTypes === "array") {
      gen.if((0, codegen_1._)`${dataType} == 'object' && Array.isArray(${data}) && ${data}.length == 1`, () => gen.assign(data, (0, codegen_1._)`${data}[0]`).assign(dataType, (0, codegen_1._)`typeof ${data}`).if(checkDataTypes(types, data, opts.strictNumbers), () => gen.assign(coerced, data)));
    }
    gen.if((0, codegen_1._)`${coerced} !== undefined`);
    for (const t of coerceTo) {
      if (COERCIBLE.has(t) || t === "array" && opts.coerceTypes === "array") {
        coerceSpecificType(t);
      }
    }
    gen.else();
    reportTypeError(it);
    gen.endIf();
    gen.if((0, codegen_1._)`${coerced} !== undefined`, () => {
      gen.assign(data, coerced);
      assignParentData(it, coerced);
    });
    function coerceSpecificType(t) {
      switch (t) {
        case "string":
          gen.elseIf((0, codegen_1._)`${dataType} == "number" || ${dataType} == "boolean"`).assign(coerced, (0, codegen_1._)`"" + ${data}`).elseIf((0, codegen_1._)`${data} === null`).assign(coerced, (0, codegen_1._)`""`);
          return;
        case "number":
          gen.elseIf((0, codegen_1._)`${dataType} == "boolean" || ${data} === null
              || (${dataType} == "string" && ${data} && ${data} == +${data})`).assign(coerced, (0, codegen_1._)`+${data}`);
          return;
        case "integer":
          gen.elseIf((0, codegen_1._)`${dataType} === "boolean" || ${data} === null
              || (${dataType} === "string" && ${data} && ${data} == +${data} && !(${data} % 1))`).assign(coerced, (0, codegen_1._)`+${data}`);
          return;
        case "boolean":
          gen.elseIf((0, codegen_1._)`${data} === "false" || ${data} === 0 || ${data} === null`).assign(coerced, false).elseIf((0, codegen_1._)`${data} === "true" || ${data} === 1`).assign(coerced, true);
          return;
        case "null":
          gen.elseIf((0, codegen_1._)`${data} === "" || ${data} === 0 || ${data} === false`);
          gen.assign(coerced, null);
          return;
        case "array":
          gen.elseIf((0, codegen_1._)`${dataType} === "string" || ${dataType} === "number"
              || ${dataType} === "boolean" || ${data} === null`).assign(coerced, (0, codegen_1._)`[${data}]`);
      }
    }
  }
  function assignParentData({ gen, parentData, parentDataProperty }, expr) {
    gen.if((0, codegen_1._)`${parentData} !== undefined`, () => gen.assign((0, codegen_1._)`${parentData}[${parentDataProperty}]`, expr));
  }
  function checkDataType(dataType, data, strictNums, correct = DataType.Correct) {
    const EQ = correct === DataType.Correct ? codegen_1.operators.EQ : codegen_1.operators.NEQ;
    let cond;
    switch (dataType) {
      case "null":
        return (0, codegen_1._)`${data} ${EQ} null`;
      case "array":
        cond = (0, codegen_1._)`Array.isArray(${data})`;
        break;
      case "object":
        cond = (0, codegen_1._)`${data} && typeof ${data} == "object" && !Array.isArray(${data})`;
        break;
      case "integer":
        cond = numCond((0, codegen_1._)`!(${data} % 1) && !isNaN(${data})`);
        break;
      case "number":
        cond = numCond();
        break;
      default:
        return (0, codegen_1._)`typeof ${data} ${EQ} ${dataType}`;
    }
    return correct === DataType.Correct ? cond : (0, codegen_1.not)(cond);
    function numCond(_cond = codegen_1.nil) {
      return (0, codegen_1.and)((0, codegen_1._)`typeof ${data} == "number"`, _cond, strictNums ? (0, codegen_1._)`isFinite(${data})` : codegen_1.nil);
    }
  }
  exports.checkDataType = checkDataType;
  function checkDataTypes(dataTypes, data, strictNums, correct) {
    if (dataTypes.length === 1) {
      return checkDataType(dataTypes[0], data, strictNums, correct);
    }
    let cond;
    const types = (0, util_1.toHash)(dataTypes);
    if (types.array && types.object) {
      const notObj = (0, codegen_1._)`typeof ${data} != "object"`;
      cond = types.null ? notObj : (0, codegen_1._)`!${data} || ${notObj}`;
      delete types.null;
      delete types.array;
      delete types.object;
    } else {
      cond = codegen_1.nil;
    }
    if (types.number)
      delete types.integer;
    for (const t in types)
      cond = (0, codegen_1.and)(cond, checkDataType(t, data, strictNums, correct));
    return cond;
  }
  exports.checkDataTypes = checkDataTypes;
  var typeError = {
    message: ({ schema }) => `must be ${schema}`,
    params: ({ schema, schemaValue }) => typeof schema == "string" ? (0, codegen_1._)`{type: ${schema}}` : (0, codegen_1._)`{type: ${schemaValue}}`
  };
  function reportTypeError(it) {
    const cxt = getTypeErrorContext(it);
    (0, errors_1.reportError)(cxt, typeError);
  }
  exports.reportTypeError = reportTypeError;
  function getTypeErrorContext(it) {
    const { gen, data, schema } = it;
    const schemaCode = (0, util_1.schemaRefOrVal)(it, schema, "type");
    return {
      gen,
      keyword: "type",
      data,
      schema: schema.type,
      schemaCode,
      schemaValue: schemaCode,
      parentSchema: schema,
      params: {},
      it
    };
  }
});

// node_modules/ajv/dist/compile/validate/defaults.js
var require_defaults = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.assignDefaults = undefined;
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  function assignDefaults(it, ty) {
    const { properties, items } = it.schema;
    if (ty === "object" && properties) {
      for (const key in properties) {
        assignDefault(it, key, properties[key].default);
      }
    } else if (ty === "array" && Array.isArray(items)) {
      items.forEach((sch, i) => assignDefault(it, i, sch.default));
    }
  }
  exports.assignDefaults = assignDefaults;
  function assignDefault(it, prop, defaultValue) {
    const { gen, compositeRule, data, opts } = it;
    if (defaultValue === undefined)
      return;
    const childData = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(prop)}`;
    if (compositeRule) {
      (0, util_1.checkStrictMode)(it, `default is ignored for: ${childData}`);
      return;
    }
    let condition = (0, codegen_1._)`${childData} === undefined`;
    if (opts.useDefaults === "empty") {
      condition = (0, codegen_1._)`${condition} || ${childData} === null || ${childData} === ""`;
    }
    gen.if(condition, (0, codegen_1._)`${childData} = ${(0, codegen_1.stringify)(defaultValue)}`);
  }
});

// node_modules/ajv/dist/vocabularies/code.js
var require_code2 = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.validateUnion = exports.validateArray = exports.usePattern = exports.callValidateCode = exports.schemaProperties = exports.allSchemaProperties = exports.noPropertyInData = exports.propertyInData = exports.isOwnProperty = exports.hasPropFunc = exports.reportMissingProp = exports.checkMissingProp = exports.checkReportMissingProp = undefined;
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var names_1 = require_names();
  var util_2 = require_util();
  function checkReportMissingProp(cxt, prop) {
    const { gen, data, it } = cxt;
    gen.if(noPropertyInData(gen, data, prop, it.opts.ownProperties), () => {
      cxt.setParams({ missingProperty: (0, codegen_1._)`${prop}` }, true);
      cxt.error();
    });
  }
  exports.checkReportMissingProp = checkReportMissingProp;
  function checkMissingProp({ gen, data, it: { opts } }, properties, missing) {
    return (0, codegen_1.or)(...properties.map((prop) => (0, codegen_1.and)(noPropertyInData(gen, data, prop, opts.ownProperties), (0, codegen_1._)`${missing} = ${prop}`)));
  }
  exports.checkMissingProp = checkMissingProp;
  function reportMissingProp(cxt, missing) {
    cxt.setParams({ missingProperty: missing }, true);
    cxt.error();
  }
  exports.reportMissingProp = reportMissingProp;
  function hasPropFunc(gen) {
    return gen.scopeValue("func", {
      ref: Object.prototype.hasOwnProperty,
      code: (0, codegen_1._)`Object.prototype.hasOwnProperty`
    });
  }
  exports.hasPropFunc = hasPropFunc;
  function isOwnProperty(gen, data, property) {
    return (0, codegen_1._)`${hasPropFunc(gen)}.call(${data}, ${property})`;
  }
  exports.isOwnProperty = isOwnProperty;
  function propertyInData(gen, data, property, ownProperties) {
    const cond = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(property)} !== undefined`;
    return ownProperties ? (0, codegen_1._)`${cond} && ${isOwnProperty(gen, data, property)}` : cond;
  }
  exports.propertyInData = propertyInData;
  function noPropertyInData(gen, data, property, ownProperties) {
    const cond = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(property)} === undefined`;
    return ownProperties ? (0, codegen_1.or)(cond, (0, codegen_1.not)(isOwnProperty(gen, data, property))) : cond;
  }
  exports.noPropertyInData = noPropertyInData;
  function allSchemaProperties(schemaMap) {
    return schemaMap ? Object.keys(schemaMap).filter((p) => p !== "__proto__") : [];
  }
  exports.allSchemaProperties = allSchemaProperties;
  function schemaProperties(it, schemaMap) {
    return allSchemaProperties(schemaMap).filter((p) => !(0, util_1.alwaysValidSchema)(it, schemaMap[p]));
  }
  exports.schemaProperties = schemaProperties;
  function callValidateCode({ schemaCode, data, it: { gen, topSchemaRef, schemaPath, errorPath }, it }, func, context, passSchema) {
    const dataAndSchema = passSchema ? (0, codegen_1._)`${schemaCode}, ${data}, ${topSchemaRef}${schemaPath}` : data;
    const valCxt = [
      [names_1.default.instancePath, (0, codegen_1.strConcat)(names_1.default.instancePath, errorPath)],
      [names_1.default.parentData, it.parentData],
      [names_1.default.parentDataProperty, it.parentDataProperty],
      [names_1.default.rootData, names_1.default.rootData]
    ];
    if (it.opts.dynamicRef)
      valCxt.push([names_1.default.dynamicAnchors, names_1.default.dynamicAnchors]);
    const args = (0, codegen_1._)`${dataAndSchema}, ${gen.object(...valCxt)}`;
    return context !== codegen_1.nil ? (0, codegen_1._)`${func}.call(${context}, ${args})` : (0, codegen_1._)`${func}(${args})`;
  }
  exports.callValidateCode = callValidateCode;
  var newRegExp = (0, codegen_1._)`new RegExp`;
  function usePattern({ gen, it: { opts } }, pattern) {
    const u = opts.unicodeRegExp ? "u" : "";
    const { regExp } = opts.code;
    const rx = regExp(pattern, u);
    return gen.scopeValue("pattern", {
      key: rx.toString(),
      ref: rx,
      code: (0, codegen_1._)`${regExp.code === "new RegExp" ? newRegExp : (0, util_2.useFunc)(gen, regExp)}(${pattern}, ${u})`
    });
  }
  exports.usePattern = usePattern;
  function validateArray(cxt) {
    const { gen, data, keyword, it } = cxt;
    const valid = gen.name("valid");
    if (it.allErrors) {
      const validArr = gen.let("valid", true);
      validateItems(() => gen.assign(validArr, false));
      return validArr;
    }
    gen.var(valid, true);
    validateItems(() => gen.break());
    return valid;
    function validateItems(notValid) {
      const len = gen.const("len", (0, codegen_1._)`${data}.length`);
      gen.forRange("i", 0, len, (i) => {
        cxt.subschema({
          keyword,
          dataProp: i,
          dataPropType: util_1.Type.Num
        }, valid);
        gen.if((0, codegen_1.not)(valid), notValid);
      });
    }
  }
  exports.validateArray = validateArray;
  function validateUnion(cxt) {
    const { gen, schema, keyword, it } = cxt;
    if (!Array.isArray(schema))
      throw new Error("ajv implementation error");
    const alwaysValid = schema.some((sch) => (0, util_1.alwaysValidSchema)(it, sch));
    if (alwaysValid && !it.opts.unevaluated)
      return;
    const valid = gen.let("valid", false);
    const schValid = gen.name("_valid");
    gen.block(() => schema.forEach((_sch, i) => {
      const schCxt = cxt.subschema({
        keyword,
        schemaProp: i,
        compositeRule: true
      }, schValid);
      gen.assign(valid, (0, codegen_1._)`${valid} || ${schValid}`);
      const merged = cxt.mergeValidEvaluated(schCxt, schValid);
      if (!merged)
        gen.if((0, codegen_1.not)(valid));
    }));
    cxt.result(valid, () => cxt.reset(), () => cxt.error(true));
  }
  exports.validateUnion = validateUnion;
});

// node_modules/ajv/dist/compile/validate/keyword.js
var require_keyword = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.validateKeywordUsage = exports.validSchemaType = exports.funcKeywordCode = exports.macroKeywordCode = undefined;
  var codegen_1 = require_codegen();
  var names_1 = require_names();
  var code_1 = require_code2();
  var errors_1 = require_errors();
  function macroKeywordCode(cxt, def) {
    const { gen, keyword, schema, parentSchema, it } = cxt;
    const macroSchema = def.macro.call(it.self, schema, parentSchema, it);
    const schemaRef = useKeyword(gen, keyword, macroSchema);
    if (it.opts.validateSchema !== false)
      it.self.validateSchema(macroSchema, true);
    const valid = gen.name("valid");
    cxt.subschema({
      schema: macroSchema,
      schemaPath: codegen_1.nil,
      errSchemaPath: `${it.errSchemaPath}/${keyword}`,
      topSchemaRef: schemaRef,
      compositeRule: true
    }, valid);
    cxt.pass(valid, () => cxt.error(true));
  }
  exports.macroKeywordCode = macroKeywordCode;
  function funcKeywordCode(cxt, def) {
    var _a;
    const { gen, keyword, schema, parentSchema, $data, it } = cxt;
    checkAsyncKeyword(it, def);
    const validate = !$data && def.compile ? def.compile.call(it.self, schema, parentSchema, it) : def.validate;
    const validateRef = useKeyword(gen, keyword, validate);
    const valid = gen.let("valid");
    cxt.block$data(valid, validateKeyword);
    cxt.ok((_a = def.valid) !== null && _a !== undefined ? _a : valid);
    function validateKeyword() {
      if (def.errors === false) {
        assignValid();
        if (def.modifying)
          modifyData(cxt);
        reportErrs(() => cxt.error());
      } else {
        const ruleErrs = def.async ? validateAsync() : validateSync();
        if (def.modifying)
          modifyData(cxt);
        reportErrs(() => addErrs(cxt, ruleErrs));
      }
    }
    function validateAsync() {
      const ruleErrs = gen.let("ruleErrs", null);
      gen.try(() => assignValid((0, codegen_1._)`await `), (e) => gen.assign(valid, false).if((0, codegen_1._)`${e} instanceof ${it.ValidationError}`, () => gen.assign(ruleErrs, (0, codegen_1._)`${e}.errors`), () => gen.throw(e)));
      return ruleErrs;
    }
    function validateSync() {
      const validateErrs = (0, codegen_1._)`${validateRef}.errors`;
      gen.assign(validateErrs, null);
      assignValid(codegen_1.nil);
      return validateErrs;
    }
    function assignValid(_await = def.async ? (0, codegen_1._)`await ` : codegen_1.nil) {
      const passCxt = it.opts.passContext ? names_1.default.this : names_1.default.self;
      const passSchema = !(("compile" in def) && !$data || def.schema === false);
      gen.assign(valid, (0, codegen_1._)`${_await}${(0, code_1.callValidateCode)(cxt, validateRef, passCxt, passSchema)}`, def.modifying);
    }
    function reportErrs(errors) {
      var _a2;
      gen.if((0, codegen_1.not)((_a2 = def.valid) !== null && _a2 !== undefined ? _a2 : valid), errors);
    }
  }
  exports.funcKeywordCode = funcKeywordCode;
  function modifyData(cxt) {
    const { gen, data, it } = cxt;
    gen.if(it.parentData, () => gen.assign(data, (0, codegen_1._)`${it.parentData}[${it.parentDataProperty}]`));
  }
  function addErrs(cxt, errs) {
    const { gen } = cxt;
    gen.if((0, codegen_1._)`Array.isArray(${errs})`, () => {
      gen.assign(names_1.default.vErrors, (0, codegen_1._)`${names_1.default.vErrors} === null ? ${errs} : ${names_1.default.vErrors}.concat(${errs})`).assign(names_1.default.errors, (0, codegen_1._)`${names_1.default.vErrors}.length`);
      (0, errors_1.extendErrors)(cxt);
    }, () => cxt.error());
  }
  function checkAsyncKeyword({ schemaEnv }, def) {
    if (def.async && !schemaEnv.$async)
      throw new Error("async keyword in sync schema");
  }
  function useKeyword(gen, keyword, result) {
    if (result === undefined)
      throw new Error(`keyword "${keyword}" failed to compile`);
    return gen.scopeValue("keyword", typeof result == "function" ? { ref: result } : { ref: result, code: (0, codegen_1.stringify)(result) });
  }
  function validSchemaType(schema, schemaType, allowUndefined = false) {
    return !schemaType.length || schemaType.some((st) => st === "array" ? Array.isArray(schema) : st === "object" ? schema && typeof schema == "object" && !Array.isArray(schema) : typeof schema == st || allowUndefined && typeof schema == "undefined");
  }
  exports.validSchemaType = validSchemaType;
  function validateKeywordUsage({ schema, opts, self, errSchemaPath }, def, keyword) {
    if (Array.isArray(def.keyword) ? !def.keyword.includes(keyword) : def.keyword !== keyword) {
      throw new Error("ajv implementation error");
    }
    const deps = def.dependencies;
    if (deps === null || deps === undefined ? undefined : deps.some((kwd) => !Object.prototype.hasOwnProperty.call(schema, kwd))) {
      throw new Error(`parent schema must have dependencies of ${keyword}: ${deps.join(",")}`);
    }
    if (def.validateSchema) {
      const valid = def.validateSchema(schema[keyword]);
      if (!valid) {
        const msg = `keyword "${keyword}" value is invalid at path "${errSchemaPath}": ` + self.errorsText(def.validateSchema.errors);
        if (opts.validateSchema === "log")
          self.logger.error(msg);
        else
          throw new Error(msg);
      }
    }
  }
  exports.validateKeywordUsage = validateKeywordUsage;
});

// node_modules/ajv/dist/compile/validate/subschema.js
var require_subschema = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.extendSubschemaMode = exports.extendSubschemaData = exports.getSubschema = undefined;
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  function getSubschema(it, { keyword, schemaProp, schema, schemaPath, errSchemaPath, topSchemaRef }) {
    if (keyword !== undefined && schema !== undefined) {
      throw new Error('both "keyword" and "schema" passed, only one allowed');
    }
    if (keyword !== undefined) {
      const sch = it.schema[keyword];
      return schemaProp === undefined ? {
        schema: sch,
        schemaPath: (0, codegen_1._)`${it.schemaPath}${(0, codegen_1.getProperty)(keyword)}`,
        errSchemaPath: `${it.errSchemaPath}/${keyword}`
      } : {
        schema: sch[schemaProp],
        schemaPath: (0, codegen_1._)`${it.schemaPath}${(0, codegen_1.getProperty)(keyword)}${(0, codegen_1.getProperty)(schemaProp)}`,
        errSchemaPath: `${it.errSchemaPath}/${keyword}/${(0, util_1.escapeFragment)(schemaProp)}`
      };
    }
    if (schema !== undefined) {
      if (schemaPath === undefined || errSchemaPath === undefined || topSchemaRef === undefined) {
        throw new Error('"schemaPath", "errSchemaPath" and "topSchemaRef" are required with "schema"');
      }
      return {
        schema,
        schemaPath,
        topSchemaRef,
        errSchemaPath
      };
    }
    throw new Error('either "keyword" or "schema" must be passed');
  }
  exports.getSubschema = getSubschema;
  function extendSubschemaData(subschema, it, { dataProp, dataPropType: dpType, data, dataTypes, propertyName }) {
    if (data !== undefined && dataProp !== undefined) {
      throw new Error('both "data" and "dataProp" passed, only one allowed');
    }
    const { gen } = it;
    if (dataProp !== undefined) {
      const { errorPath, dataPathArr, opts } = it;
      const nextData = gen.let("data", (0, codegen_1._)`${it.data}${(0, codegen_1.getProperty)(dataProp)}`, true);
      dataContextProps(nextData);
      subschema.errorPath = (0, codegen_1.str)`${errorPath}${(0, util_1.getErrorPath)(dataProp, dpType, opts.jsPropertySyntax)}`;
      subschema.parentDataProperty = (0, codegen_1._)`${dataProp}`;
      subschema.dataPathArr = [...dataPathArr, subschema.parentDataProperty];
    }
    if (data !== undefined) {
      const nextData = data instanceof codegen_1.Name ? data : gen.let("data", data, true);
      dataContextProps(nextData);
      if (propertyName !== undefined)
        subschema.propertyName = propertyName;
    }
    if (dataTypes)
      subschema.dataTypes = dataTypes;
    function dataContextProps(_nextData) {
      subschema.data = _nextData;
      subschema.dataLevel = it.dataLevel + 1;
      subschema.dataTypes = [];
      it.definedProperties = new Set;
      subschema.parentData = it.data;
      subschema.dataNames = [...it.dataNames, _nextData];
    }
  }
  exports.extendSubschemaData = extendSubschemaData;
  function extendSubschemaMode(subschema, { jtdDiscriminator, jtdMetadata, compositeRule, createErrors, allErrors }) {
    if (compositeRule !== undefined)
      subschema.compositeRule = compositeRule;
    if (createErrors !== undefined)
      subschema.createErrors = createErrors;
    if (allErrors !== undefined)
      subschema.allErrors = allErrors;
    subschema.jtdDiscriminator = jtdDiscriminator;
    subschema.jtdMetadata = jtdMetadata;
  }
  exports.extendSubschemaMode = extendSubschemaMode;
});

// node_modules/fast-deep-equal/index.js
var require_fast_deep_equal = __commonJS((exports, module) => {
  module.exports = function equal(a, b) {
    if (a === b)
      return true;
    if (a && b && typeof a == "object" && typeof b == "object") {
      if (a.constructor !== b.constructor)
        return false;
      var length, i, keys;
      if (Array.isArray(a)) {
        length = a.length;
        if (length != b.length)
          return false;
        for (i = length;i-- !== 0; )
          if (!equal(a[i], b[i]))
            return false;
        return true;
      }
      if (a.constructor === RegExp)
        return a.source === b.source && a.flags === b.flags;
      if (a.valueOf !== Object.prototype.valueOf)
        return a.valueOf() === b.valueOf();
      if (a.toString !== Object.prototype.toString)
        return a.toString() === b.toString();
      keys = Object.keys(a);
      length = keys.length;
      if (length !== Object.keys(b).length)
        return false;
      for (i = length;i-- !== 0; )
        if (!Object.prototype.hasOwnProperty.call(b, keys[i]))
          return false;
      for (i = length;i-- !== 0; ) {
        var key = keys[i];
        if (!equal(a[key], b[key]))
          return false;
      }
      return true;
    }
    return a !== a && b !== b;
  };
});

// node_modules/json-schema-traverse/index.js
var require_json_schema_traverse = __commonJS((exports, module) => {
  var traverse = module.exports = function(schema, opts, cb) {
    if (typeof opts == "function") {
      cb = opts;
      opts = {};
    }
    cb = opts.cb || cb;
    var pre = typeof cb == "function" ? cb : cb.pre || function() {};
    var post = cb.post || function() {};
    _traverse(opts, pre, post, schema, "", schema);
  };
  traverse.keywords = {
    additionalItems: true,
    items: true,
    contains: true,
    additionalProperties: true,
    propertyNames: true,
    not: true,
    if: true,
    then: true,
    else: true
  };
  traverse.arrayKeywords = {
    items: true,
    allOf: true,
    anyOf: true,
    oneOf: true
  };
  traverse.propsKeywords = {
    $defs: true,
    definitions: true,
    properties: true,
    patternProperties: true,
    dependencies: true
  };
  traverse.skipKeywords = {
    default: true,
    enum: true,
    const: true,
    required: true,
    maximum: true,
    minimum: true,
    exclusiveMaximum: true,
    exclusiveMinimum: true,
    multipleOf: true,
    maxLength: true,
    minLength: true,
    pattern: true,
    format: true,
    maxItems: true,
    minItems: true,
    uniqueItems: true,
    maxProperties: true,
    minProperties: true
  };
  function _traverse(opts, pre, post, schema, jsonPtr, rootSchema, parentJsonPtr, parentKeyword, parentSchema, keyIndex) {
    if (schema && typeof schema == "object" && !Array.isArray(schema)) {
      pre(schema, jsonPtr, rootSchema, parentJsonPtr, parentKeyword, parentSchema, keyIndex);
      for (var key in schema) {
        var sch = schema[key];
        if (Array.isArray(sch)) {
          if (key in traverse.arrayKeywords) {
            for (var i = 0;i < sch.length; i++)
              _traverse(opts, pre, post, sch[i], jsonPtr + "/" + key + "/" + i, rootSchema, jsonPtr, key, schema, i);
          }
        } else if (key in traverse.propsKeywords) {
          if (sch && typeof sch == "object") {
            for (var prop in sch)
              _traverse(opts, pre, post, sch[prop], jsonPtr + "/" + key + "/" + escapeJsonPtr(prop), rootSchema, jsonPtr, key, schema, prop);
          }
        } else if (key in traverse.keywords || opts.allKeys && !(key in traverse.skipKeywords)) {
          _traverse(opts, pre, post, sch, jsonPtr + "/" + key, rootSchema, jsonPtr, key, schema);
        }
      }
      post(schema, jsonPtr, rootSchema, parentJsonPtr, parentKeyword, parentSchema, keyIndex);
    }
  }
  function escapeJsonPtr(str) {
    return str.replace(/~/g, "~0").replace(/\//g, "~1");
  }
});

// node_modules/ajv/dist/compile/resolve.js
var require_resolve = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.getSchemaRefs = exports.resolveUrl = exports.normalizeId = exports._getFullPath = exports.getFullPath = exports.inlineRef = undefined;
  var util_1 = require_util();
  var equal = require_fast_deep_equal();
  var traverse = require_json_schema_traverse();
  var SIMPLE_INLINED = new Set([
    "type",
    "format",
    "pattern",
    "maxLength",
    "minLength",
    "maxProperties",
    "minProperties",
    "maxItems",
    "minItems",
    "maximum",
    "minimum",
    "uniqueItems",
    "multipleOf",
    "required",
    "enum",
    "const"
  ]);
  function inlineRef(schema, limit = true) {
    if (typeof schema == "boolean")
      return true;
    if (limit === true)
      return !hasRef(schema);
    if (!limit)
      return false;
    return countKeys(schema) <= limit;
  }
  exports.inlineRef = inlineRef;
  var REF_KEYWORDS = new Set([
    "$ref",
    "$recursiveRef",
    "$recursiveAnchor",
    "$dynamicRef",
    "$dynamicAnchor"
  ]);
  function hasRef(schema) {
    for (const key in schema) {
      if (REF_KEYWORDS.has(key))
        return true;
      const sch = schema[key];
      if (Array.isArray(sch) && sch.some(hasRef))
        return true;
      if (typeof sch == "object" && hasRef(sch))
        return true;
    }
    return false;
  }
  function countKeys(schema) {
    let count = 0;
    for (const key in schema) {
      if (key === "$ref")
        return Infinity;
      count++;
      if (SIMPLE_INLINED.has(key))
        continue;
      if (typeof schema[key] == "object") {
        (0, util_1.eachItem)(schema[key], (sch) => count += countKeys(sch));
      }
      if (count === Infinity)
        return Infinity;
    }
    return count;
  }
  function getFullPath(resolver, id = "", normalize) {
    if (normalize !== false)
      id = normalizeId(id);
    const p = resolver.parse(id);
    return _getFullPath(resolver, p);
  }
  exports.getFullPath = getFullPath;
  function _getFullPath(resolver, p) {
    const serialized = resolver.serialize(p);
    return serialized.split("#")[0] + "#";
  }
  exports._getFullPath = _getFullPath;
  var TRAILING_SLASH_HASH = /#\/?$/;
  function normalizeId(id) {
    return id ? id.replace(TRAILING_SLASH_HASH, "") : "";
  }
  exports.normalizeId = normalizeId;
  function resolveUrl(resolver, baseId, id) {
    id = normalizeId(id);
    return resolver.resolve(baseId, id);
  }
  exports.resolveUrl = resolveUrl;
  var ANCHOR = /^[a-z_][-a-z0-9._]*$/i;
  function getSchemaRefs(schema, baseId) {
    if (typeof schema == "boolean")
      return {};
    const { schemaId, uriResolver } = this.opts;
    const schId = normalizeId(schema[schemaId] || baseId);
    const baseIds = { "": schId };
    const pathPrefix = getFullPath(uriResolver, schId, false);
    const localRefs = {};
    const schemaRefs = new Set;
    traverse(schema, { allKeys: true }, (sch, jsonPtr, _, parentJsonPtr) => {
      if (parentJsonPtr === undefined)
        return;
      const fullPath = pathPrefix + jsonPtr;
      let innerBaseId = baseIds[parentJsonPtr];
      if (typeof sch[schemaId] == "string")
        innerBaseId = addRef.call(this, sch[schemaId]);
      addAnchor.call(this, sch.$anchor);
      addAnchor.call(this, sch.$dynamicAnchor);
      baseIds[jsonPtr] = innerBaseId;
      function addRef(ref) {
        const _resolve = this.opts.uriResolver.resolve;
        ref = normalizeId(innerBaseId ? _resolve(innerBaseId, ref) : ref);
        if (schemaRefs.has(ref))
          throw ambiguos(ref);
        schemaRefs.add(ref);
        let schOrRef = this.refs[ref];
        if (typeof schOrRef == "string")
          schOrRef = this.refs[schOrRef];
        if (typeof schOrRef == "object") {
          checkAmbiguosRef(sch, schOrRef.schema, ref);
        } else if (ref !== normalizeId(fullPath)) {
          if (ref[0] === "#") {
            checkAmbiguosRef(sch, localRefs[ref], ref);
            localRefs[ref] = sch;
          } else {
            this.refs[ref] = fullPath;
          }
        }
        return ref;
      }
      function addAnchor(anchor) {
        if (typeof anchor == "string") {
          if (!ANCHOR.test(anchor))
            throw new Error(`invalid anchor "${anchor}"`);
          addRef.call(this, `#${anchor}`);
        }
      }
    });
    return localRefs;
    function checkAmbiguosRef(sch1, sch2, ref) {
      if (sch2 !== undefined && !equal(sch1, sch2))
        throw ambiguos(ref);
    }
    function ambiguos(ref) {
      return new Error(`reference "${ref}" resolves to more than one schema`);
    }
  }
  exports.getSchemaRefs = getSchemaRefs;
});

// node_modules/ajv/dist/compile/validate/index.js
var require_validate = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.getData = exports.KeywordCxt = exports.validateFunctionCode = undefined;
  var boolSchema_1 = require_boolSchema();
  var dataType_1 = require_dataType();
  var applicability_1 = require_applicability();
  var dataType_2 = require_dataType();
  var defaults_1 = require_defaults();
  var keyword_1 = require_keyword();
  var subschema_1 = require_subschema();
  var codegen_1 = require_codegen();
  var names_1 = require_names();
  var resolve_1 = require_resolve();
  var util_1 = require_util();
  var errors_1 = require_errors();
  function validateFunctionCode(it) {
    if (isSchemaObj(it)) {
      checkKeywords(it);
      if (schemaCxtHasRules(it)) {
        topSchemaObjCode(it);
        return;
      }
    }
    validateFunction(it, () => (0, boolSchema_1.topBoolOrEmptySchema)(it));
  }
  exports.validateFunctionCode = validateFunctionCode;
  function validateFunction({ gen, validateName, schema, schemaEnv, opts }, body) {
    if (opts.code.es5) {
      gen.func(validateName, (0, codegen_1._)`${names_1.default.data}, ${names_1.default.valCxt}`, schemaEnv.$async, () => {
        gen.code((0, codegen_1._)`"use strict"; ${funcSourceUrl(schema, opts)}`);
        destructureValCxtES5(gen, opts);
        gen.code(body);
      });
    } else {
      gen.func(validateName, (0, codegen_1._)`${names_1.default.data}, ${destructureValCxt(opts)}`, schemaEnv.$async, () => gen.code(funcSourceUrl(schema, opts)).code(body));
    }
  }
  function destructureValCxt(opts) {
    return (0, codegen_1._)`{${names_1.default.instancePath}="", ${names_1.default.parentData}, ${names_1.default.parentDataProperty}, ${names_1.default.rootData}=${names_1.default.data}${opts.dynamicRef ? (0, codegen_1._)`, ${names_1.default.dynamicAnchors}={}` : codegen_1.nil}}={}`;
  }
  function destructureValCxtES5(gen, opts) {
    gen.if(names_1.default.valCxt, () => {
      gen.var(names_1.default.instancePath, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.instancePath}`);
      gen.var(names_1.default.parentData, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.parentData}`);
      gen.var(names_1.default.parentDataProperty, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.parentDataProperty}`);
      gen.var(names_1.default.rootData, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.rootData}`);
      if (opts.dynamicRef)
        gen.var(names_1.default.dynamicAnchors, (0, codegen_1._)`${names_1.default.valCxt}.${names_1.default.dynamicAnchors}`);
    }, () => {
      gen.var(names_1.default.instancePath, (0, codegen_1._)`""`);
      gen.var(names_1.default.parentData, (0, codegen_1._)`undefined`);
      gen.var(names_1.default.parentDataProperty, (0, codegen_1._)`undefined`);
      gen.var(names_1.default.rootData, names_1.default.data);
      if (opts.dynamicRef)
        gen.var(names_1.default.dynamicAnchors, (0, codegen_1._)`{}`);
    });
  }
  function topSchemaObjCode(it) {
    const { schema, opts, gen } = it;
    validateFunction(it, () => {
      if (opts.$comment && schema.$comment)
        commentKeyword(it);
      checkNoDefault(it);
      gen.let(names_1.default.vErrors, null);
      gen.let(names_1.default.errors, 0);
      if (opts.unevaluated)
        resetEvaluated(it);
      typeAndKeywords(it);
      returnResults(it);
    });
    return;
  }
  function resetEvaluated(it) {
    const { gen, validateName } = it;
    it.evaluated = gen.const("evaluated", (0, codegen_1._)`${validateName}.evaluated`);
    gen.if((0, codegen_1._)`${it.evaluated}.dynamicProps`, () => gen.assign((0, codegen_1._)`${it.evaluated}.props`, (0, codegen_1._)`undefined`));
    gen.if((0, codegen_1._)`${it.evaluated}.dynamicItems`, () => gen.assign((0, codegen_1._)`${it.evaluated}.items`, (0, codegen_1._)`undefined`));
  }
  function funcSourceUrl(schema, opts) {
    const schId = typeof schema == "object" && schema[opts.schemaId];
    return schId && (opts.code.source || opts.code.process) ? (0, codegen_1._)`/*# sourceURL=${schId} */` : codegen_1.nil;
  }
  function subschemaCode(it, valid) {
    if (isSchemaObj(it)) {
      checkKeywords(it);
      if (schemaCxtHasRules(it)) {
        subSchemaObjCode(it, valid);
        return;
      }
    }
    (0, boolSchema_1.boolOrEmptySchema)(it, valid);
  }
  function schemaCxtHasRules({ schema, self }) {
    if (typeof schema == "boolean")
      return !schema;
    for (const key in schema)
      if (self.RULES.all[key])
        return true;
    return false;
  }
  function isSchemaObj(it) {
    return typeof it.schema != "boolean";
  }
  function subSchemaObjCode(it, valid) {
    const { schema, gen, opts } = it;
    if (opts.$comment && schema.$comment)
      commentKeyword(it);
    updateContext(it);
    checkAsyncSchema(it);
    const errsCount = gen.const("_errs", names_1.default.errors);
    typeAndKeywords(it, errsCount);
    gen.var(valid, (0, codegen_1._)`${errsCount} === ${names_1.default.errors}`);
  }
  function checkKeywords(it) {
    (0, util_1.checkUnknownRules)(it);
    checkRefsAndKeywords(it);
  }
  function typeAndKeywords(it, errsCount) {
    if (it.opts.jtd)
      return schemaKeywords(it, [], false, errsCount);
    const types = (0, dataType_1.getSchemaTypes)(it.schema);
    const checkedTypes = (0, dataType_1.coerceAndCheckDataType)(it, types);
    schemaKeywords(it, types, !checkedTypes, errsCount);
  }
  function checkRefsAndKeywords(it) {
    const { schema, errSchemaPath, opts, self } = it;
    if (schema.$ref && opts.ignoreKeywordsWithRef && (0, util_1.schemaHasRulesButRef)(schema, self.RULES)) {
      self.logger.warn(`$ref: keywords ignored in schema at path "${errSchemaPath}"`);
    }
  }
  function checkNoDefault(it) {
    const { schema, opts } = it;
    if (schema.default !== undefined && opts.useDefaults && opts.strictSchema) {
      (0, util_1.checkStrictMode)(it, "default is ignored in the schema root");
    }
  }
  function updateContext(it) {
    const schId = it.schema[it.opts.schemaId];
    if (schId)
      it.baseId = (0, resolve_1.resolveUrl)(it.opts.uriResolver, it.baseId, schId);
  }
  function checkAsyncSchema(it) {
    if (it.schema.$async && !it.schemaEnv.$async)
      throw new Error("async schema in sync schema");
  }
  function commentKeyword({ gen, schemaEnv, schema, errSchemaPath, opts }) {
    const msg = schema.$comment;
    if (opts.$comment === true) {
      gen.code((0, codegen_1._)`${names_1.default.self}.logger.log(${msg})`);
    } else if (typeof opts.$comment == "function") {
      const schemaPath = (0, codegen_1.str)`${errSchemaPath}/$comment`;
      const rootName = gen.scopeValue("root", { ref: schemaEnv.root });
      gen.code((0, codegen_1._)`${names_1.default.self}.opts.$comment(${msg}, ${schemaPath}, ${rootName}.schema)`);
    }
  }
  function returnResults(it) {
    const { gen, schemaEnv, validateName, ValidationError, opts } = it;
    if (schemaEnv.$async) {
      gen.if((0, codegen_1._)`${names_1.default.errors} === 0`, () => gen.return(names_1.default.data), () => gen.throw((0, codegen_1._)`new ${ValidationError}(${names_1.default.vErrors})`));
    } else {
      gen.assign((0, codegen_1._)`${validateName}.errors`, names_1.default.vErrors);
      if (opts.unevaluated)
        assignEvaluated(it);
      gen.return((0, codegen_1._)`${names_1.default.errors} === 0`);
    }
  }
  function assignEvaluated({ gen, evaluated, props, items }) {
    if (props instanceof codegen_1.Name)
      gen.assign((0, codegen_1._)`${evaluated}.props`, props);
    if (items instanceof codegen_1.Name)
      gen.assign((0, codegen_1._)`${evaluated}.items`, items);
  }
  function schemaKeywords(it, types, typeErrors, errsCount) {
    const { gen, schema, data, allErrors, opts, self } = it;
    const { RULES } = self;
    if (schema.$ref && (opts.ignoreKeywordsWithRef || !(0, util_1.schemaHasRulesButRef)(schema, RULES))) {
      gen.block(() => keywordCode(it, "$ref", RULES.all.$ref.definition));
      return;
    }
    if (!opts.jtd)
      checkStrictTypes(it, types);
    gen.block(() => {
      for (const group of RULES.rules)
        groupKeywords(group);
      groupKeywords(RULES.post);
    });
    function groupKeywords(group) {
      if (!(0, applicability_1.shouldUseGroup)(schema, group))
        return;
      if (group.type) {
        gen.if((0, dataType_2.checkDataType)(group.type, data, opts.strictNumbers));
        iterateKeywords(it, group);
        if (types.length === 1 && types[0] === group.type && typeErrors) {
          gen.else();
          (0, dataType_2.reportTypeError)(it);
        }
        gen.endIf();
      } else {
        iterateKeywords(it, group);
      }
      if (!allErrors)
        gen.if((0, codegen_1._)`${names_1.default.errors} === ${errsCount || 0}`);
    }
  }
  function iterateKeywords(it, group) {
    const { gen, schema, opts: { useDefaults } } = it;
    if (useDefaults)
      (0, defaults_1.assignDefaults)(it, group.type);
    gen.block(() => {
      for (const rule of group.rules) {
        if ((0, applicability_1.shouldUseRule)(schema, rule)) {
          keywordCode(it, rule.keyword, rule.definition, group.type);
        }
      }
    });
  }
  function checkStrictTypes(it, types) {
    if (it.schemaEnv.meta || !it.opts.strictTypes)
      return;
    checkContextTypes(it, types);
    if (!it.opts.allowUnionTypes)
      checkMultipleTypes(it, types);
    checkKeywordTypes(it, it.dataTypes);
  }
  function checkContextTypes(it, types) {
    if (!types.length)
      return;
    if (!it.dataTypes.length) {
      it.dataTypes = types;
      return;
    }
    types.forEach((t) => {
      if (!includesType(it.dataTypes, t)) {
        strictTypesError(it, `type "${t}" not allowed by context "${it.dataTypes.join(",")}"`);
      }
    });
    narrowSchemaTypes(it, types);
  }
  function checkMultipleTypes(it, ts) {
    if (ts.length > 1 && !(ts.length === 2 && ts.includes("null"))) {
      strictTypesError(it, "use allowUnionTypes to allow union type keyword");
    }
  }
  function checkKeywordTypes(it, ts) {
    const rules = it.self.RULES.all;
    for (const keyword in rules) {
      const rule = rules[keyword];
      if (typeof rule == "object" && (0, applicability_1.shouldUseRule)(it.schema, rule)) {
        const { type } = rule.definition;
        if (type.length && !type.some((t) => hasApplicableType(ts, t))) {
          strictTypesError(it, `missing type "${type.join(",")}" for keyword "${keyword}"`);
        }
      }
    }
  }
  function hasApplicableType(schTs, kwdT) {
    return schTs.includes(kwdT) || kwdT === "number" && schTs.includes("integer");
  }
  function includesType(ts, t) {
    return ts.includes(t) || t === "integer" && ts.includes("number");
  }
  function narrowSchemaTypes(it, withTypes) {
    const ts = [];
    for (const t of it.dataTypes) {
      if (includesType(withTypes, t))
        ts.push(t);
      else if (withTypes.includes("integer") && t === "number")
        ts.push("integer");
    }
    it.dataTypes = ts;
  }
  function strictTypesError(it, msg) {
    const schemaPath = it.schemaEnv.baseId + it.errSchemaPath;
    msg += ` at "${schemaPath}" (strictTypes)`;
    (0, util_1.checkStrictMode)(it, msg, it.opts.strictTypes);
  }

  class KeywordCxt {
    constructor(it, def, keyword) {
      (0, keyword_1.validateKeywordUsage)(it, def, keyword);
      this.gen = it.gen;
      this.allErrors = it.allErrors;
      this.keyword = keyword;
      this.data = it.data;
      this.schema = it.schema[keyword];
      this.$data = def.$data && it.opts.$data && this.schema && this.schema.$data;
      this.schemaValue = (0, util_1.schemaRefOrVal)(it, this.schema, keyword, this.$data);
      this.schemaType = def.schemaType;
      this.parentSchema = it.schema;
      this.params = {};
      this.it = it;
      this.def = def;
      if (this.$data) {
        this.schemaCode = it.gen.const("vSchema", getData(this.$data, it));
      } else {
        this.schemaCode = this.schemaValue;
        if (!(0, keyword_1.validSchemaType)(this.schema, def.schemaType, def.allowUndefined)) {
          throw new Error(`${keyword} value must be ${JSON.stringify(def.schemaType)}`);
        }
      }
      if ("code" in def ? def.trackErrors : def.errors !== false) {
        this.errsCount = it.gen.const("_errs", names_1.default.errors);
      }
    }
    result(condition, successAction, failAction) {
      this.failResult((0, codegen_1.not)(condition), successAction, failAction);
    }
    failResult(condition, successAction, failAction) {
      this.gen.if(condition);
      if (failAction)
        failAction();
      else
        this.error();
      if (successAction) {
        this.gen.else();
        successAction();
        if (this.allErrors)
          this.gen.endIf();
      } else {
        if (this.allErrors)
          this.gen.endIf();
        else
          this.gen.else();
      }
    }
    pass(condition, failAction) {
      this.failResult((0, codegen_1.not)(condition), undefined, failAction);
    }
    fail(condition) {
      if (condition === undefined) {
        this.error();
        if (!this.allErrors)
          this.gen.if(false);
        return;
      }
      this.gen.if(condition);
      this.error();
      if (this.allErrors)
        this.gen.endIf();
      else
        this.gen.else();
    }
    fail$data(condition) {
      if (!this.$data)
        return this.fail(condition);
      const { schemaCode } = this;
      this.fail((0, codegen_1._)`${schemaCode} !== undefined && (${(0, codegen_1.or)(this.invalid$data(), condition)})`);
    }
    error(append, errorParams, errorPaths) {
      if (errorParams) {
        this.setParams(errorParams);
        this._error(append, errorPaths);
        this.setParams({});
        return;
      }
      this._error(append, errorPaths);
    }
    _error(append, errorPaths) {
      (append ? errors_1.reportExtraError : errors_1.reportError)(this, this.def.error, errorPaths);
    }
    $dataError() {
      (0, errors_1.reportError)(this, this.def.$dataError || errors_1.keyword$DataError);
    }
    reset() {
      if (this.errsCount === undefined)
        throw new Error('add "trackErrors" to keyword definition');
      (0, errors_1.resetErrorsCount)(this.gen, this.errsCount);
    }
    ok(cond) {
      if (!this.allErrors)
        this.gen.if(cond);
    }
    setParams(obj, assign) {
      if (assign)
        Object.assign(this.params, obj);
      else
        this.params = obj;
    }
    block$data(valid, codeBlock, $dataValid = codegen_1.nil) {
      this.gen.block(() => {
        this.check$data(valid, $dataValid);
        codeBlock();
      });
    }
    check$data(valid = codegen_1.nil, $dataValid = codegen_1.nil) {
      if (!this.$data)
        return;
      const { gen, schemaCode, schemaType, def } = this;
      gen.if((0, codegen_1.or)((0, codegen_1._)`${schemaCode} === undefined`, $dataValid));
      if (valid !== codegen_1.nil)
        gen.assign(valid, true);
      if (schemaType.length || def.validateSchema) {
        gen.elseIf(this.invalid$data());
        this.$dataError();
        if (valid !== codegen_1.nil)
          gen.assign(valid, false);
      }
      gen.else();
    }
    invalid$data() {
      const { gen, schemaCode, schemaType, def, it } = this;
      return (0, codegen_1.or)(wrong$DataType(), invalid$DataSchema());
      function wrong$DataType() {
        if (schemaType.length) {
          if (!(schemaCode instanceof codegen_1.Name))
            throw new Error("ajv implementation error");
          const st = Array.isArray(schemaType) ? schemaType : [schemaType];
          return (0, codegen_1._)`${(0, dataType_2.checkDataTypes)(st, schemaCode, it.opts.strictNumbers, dataType_2.DataType.Wrong)}`;
        }
        return codegen_1.nil;
      }
      function invalid$DataSchema() {
        if (def.validateSchema) {
          const validateSchemaRef = gen.scopeValue("validate$data", { ref: def.validateSchema });
          return (0, codegen_1._)`!${validateSchemaRef}(${schemaCode})`;
        }
        return codegen_1.nil;
      }
    }
    subschema(appl, valid) {
      const subschema = (0, subschema_1.getSubschema)(this.it, appl);
      (0, subschema_1.extendSubschemaData)(subschema, this.it, appl);
      (0, subschema_1.extendSubschemaMode)(subschema, appl);
      const nextContext = { ...this.it, ...subschema, items: undefined, props: undefined };
      subschemaCode(nextContext, valid);
      return nextContext;
    }
    mergeEvaluated(schemaCxt, toName) {
      const { it, gen } = this;
      if (!it.opts.unevaluated)
        return;
      if (it.props !== true && schemaCxt.props !== undefined) {
        it.props = util_1.mergeEvaluated.props(gen, schemaCxt.props, it.props, toName);
      }
      if (it.items !== true && schemaCxt.items !== undefined) {
        it.items = util_1.mergeEvaluated.items(gen, schemaCxt.items, it.items, toName);
      }
    }
    mergeValidEvaluated(schemaCxt, valid) {
      const { it, gen } = this;
      if (it.opts.unevaluated && (it.props !== true || it.items !== true)) {
        gen.if(valid, () => this.mergeEvaluated(schemaCxt, codegen_1.Name));
        return true;
      }
    }
  }
  exports.KeywordCxt = KeywordCxt;
  function keywordCode(it, keyword, def, ruleType) {
    const cxt = new KeywordCxt(it, def, keyword);
    if ("code" in def) {
      def.code(cxt, ruleType);
    } else if (cxt.$data && def.validate) {
      (0, keyword_1.funcKeywordCode)(cxt, def);
    } else if ("macro" in def) {
      (0, keyword_1.macroKeywordCode)(cxt, def);
    } else if (def.compile || def.validate) {
      (0, keyword_1.funcKeywordCode)(cxt, def);
    }
  }
  var JSON_POINTER = /^\/(?:[^~]|~0|~1)*$/;
  var RELATIVE_JSON_POINTER = /^([0-9]+)(#|\/(?:[^~]|~0|~1)*)?$/;
  function getData($data, { dataLevel, dataNames, dataPathArr }) {
    let jsonPointer;
    let data;
    if ($data === "")
      return names_1.default.rootData;
    if ($data[0] === "/") {
      if (!JSON_POINTER.test($data))
        throw new Error(`Invalid JSON-pointer: ${$data}`);
      jsonPointer = $data;
      data = names_1.default.rootData;
    } else {
      const matches = RELATIVE_JSON_POINTER.exec($data);
      if (!matches)
        throw new Error(`Invalid JSON-pointer: ${$data}`);
      const up = +matches[1];
      jsonPointer = matches[2];
      if (jsonPointer === "#") {
        if (up >= dataLevel)
          throw new Error(errorMsg("property/index", up));
        return dataPathArr[dataLevel - up];
      }
      if (up > dataLevel)
        throw new Error(errorMsg("data", up));
      data = dataNames[dataLevel - up];
      if (!jsonPointer)
        return data;
    }
    let expr = data;
    const segments = jsonPointer.split("/");
    for (const segment of segments) {
      if (segment) {
        data = (0, codegen_1._)`${data}${(0, codegen_1.getProperty)((0, util_1.unescapeJsonPointer)(segment))}`;
        expr = (0, codegen_1._)`${expr} && ${data}`;
      }
    }
    return expr;
    function errorMsg(pointerType, up) {
      return `Cannot access ${pointerType} ${up} levels up, current level is ${dataLevel}`;
    }
  }
  exports.getData = getData;
});

// node_modules/ajv/dist/runtime/validation_error.js
var require_validation_error = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });

  class ValidationError extends Error {
    constructor(errors) {
      super("validation failed");
      this.errors = errors;
      this.ajv = this.validation = true;
    }
  }
  exports.default = ValidationError;
});

// node_modules/ajv/dist/compile/ref_error.js
var require_ref_error = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var resolve_1 = require_resolve();

  class MissingRefError extends Error {
    constructor(resolver, baseId, ref, msg) {
      super(msg || `can't resolve reference ${ref} from id ${baseId}`);
      this.missingRef = (0, resolve_1.resolveUrl)(resolver, baseId, ref);
      this.missingSchema = (0, resolve_1.normalizeId)((0, resolve_1.getFullPath)(resolver, this.missingRef));
    }
  }
  exports.default = MissingRefError;
});

// node_modules/ajv/dist/compile/index.js
var require_compile = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.resolveSchema = exports.getCompilingSchema = exports.resolveRef = exports.compileSchema = exports.SchemaEnv = undefined;
  var codegen_1 = require_codegen();
  var validation_error_1 = require_validation_error();
  var names_1 = require_names();
  var resolve_1 = require_resolve();
  var util_1 = require_util();
  var validate_1 = require_validate();

  class SchemaEnv {
    constructor(env) {
      var _a;
      this.refs = {};
      this.dynamicAnchors = {};
      let schema;
      if (typeof env.schema == "object")
        schema = env.schema;
      this.schema = env.schema;
      this.schemaId = env.schemaId;
      this.root = env.root || this;
      this.baseId = (_a = env.baseId) !== null && _a !== undefined ? _a : (0, resolve_1.normalizeId)(schema === null || schema === undefined ? undefined : schema[env.schemaId || "$id"]);
      this.schemaPath = env.schemaPath;
      this.localRefs = env.localRefs;
      this.meta = env.meta;
      this.$async = schema === null || schema === undefined ? undefined : schema.$async;
      this.refs = {};
    }
  }
  exports.SchemaEnv = SchemaEnv;
  function compileSchema(sch) {
    const _sch = getCompilingSchema.call(this, sch);
    if (_sch)
      return _sch;
    const rootId = (0, resolve_1.getFullPath)(this.opts.uriResolver, sch.root.baseId);
    const { es5, lines } = this.opts.code;
    const { ownProperties } = this.opts;
    const gen = new codegen_1.CodeGen(this.scope, { es5, lines, ownProperties });
    let _ValidationError;
    if (sch.$async) {
      _ValidationError = gen.scopeValue("Error", {
        ref: validation_error_1.default,
        code: (0, codegen_1._)`require("ajv/dist/runtime/validation_error").default`
      });
    }
    const validateName = gen.scopeName("validate");
    sch.validateName = validateName;
    const schemaCxt = {
      gen,
      allErrors: this.opts.allErrors,
      data: names_1.default.data,
      parentData: names_1.default.parentData,
      parentDataProperty: names_1.default.parentDataProperty,
      dataNames: [names_1.default.data],
      dataPathArr: [codegen_1.nil],
      dataLevel: 0,
      dataTypes: [],
      definedProperties: new Set,
      topSchemaRef: gen.scopeValue("schema", this.opts.code.source === true ? { ref: sch.schema, code: (0, codegen_1.stringify)(sch.schema) } : { ref: sch.schema }),
      validateName,
      ValidationError: _ValidationError,
      schema: sch.schema,
      schemaEnv: sch,
      rootId,
      baseId: sch.baseId || rootId,
      schemaPath: codegen_1.nil,
      errSchemaPath: sch.schemaPath || (this.opts.jtd ? "" : "#"),
      errorPath: (0, codegen_1._)`""`,
      opts: this.opts,
      self: this
    };
    let sourceCode;
    try {
      this._compilations.add(sch);
      (0, validate_1.validateFunctionCode)(schemaCxt);
      gen.optimize(this.opts.code.optimize);
      const validateCode = gen.toString();
      sourceCode = `${gen.scopeRefs(names_1.default.scope)}return ${validateCode}`;
      if (this.opts.code.process)
        sourceCode = this.opts.code.process(sourceCode, sch);
      const makeValidate = new Function(`${names_1.default.self}`, `${names_1.default.scope}`, sourceCode);
      const validate = makeValidate(this, this.scope.get());
      this.scope.value(validateName, { ref: validate });
      validate.errors = null;
      validate.schema = sch.schema;
      validate.schemaEnv = sch;
      if (sch.$async)
        validate.$async = true;
      if (this.opts.code.source === true) {
        validate.source = { validateName, validateCode, scopeValues: gen._values };
      }
      if (this.opts.unevaluated) {
        const { props, items } = schemaCxt;
        validate.evaluated = {
          props: props instanceof codegen_1.Name ? undefined : props,
          items: items instanceof codegen_1.Name ? undefined : items,
          dynamicProps: props instanceof codegen_1.Name,
          dynamicItems: items instanceof codegen_1.Name
        };
        if (validate.source)
          validate.source.evaluated = (0, codegen_1.stringify)(validate.evaluated);
      }
      sch.validate = validate;
      return sch;
    } catch (e) {
      delete sch.validate;
      delete sch.validateName;
      if (sourceCode)
        this.logger.error("Error compiling schema, function code:", sourceCode);
      throw e;
    } finally {
      this._compilations.delete(sch);
    }
  }
  exports.compileSchema = compileSchema;
  function resolveRef(root, baseId, ref) {
    var _a;
    ref = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, ref);
    const schOrFunc = root.refs[ref];
    if (schOrFunc)
      return schOrFunc;
    let _sch = resolve.call(this, root, ref);
    if (_sch === undefined) {
      const schema = (_a = root.localRefs) === null || _a === undefined ? undefined : _a[ref];
      const { schemaId } = this.opts;
      if (schema)
        _sch = new SchemaEnv({ schema, schemaId, root, baseId });
    }
    if (_sch === undefined)
      return;
    return root.refs[ref] = inlineOrCompile.call(this, _sch);
  }
  exports.resolveRef = resolveRef;
  function inlineOrCompile(sch) {
    if ((0, resolve_1.inlineRef)(sch.schema, this.opts.inlineRefs))
      return sch.schema;
    return sch.validate ? sch : compileSchema.call(this, sch);
  }
  function getCompilingSchema(schEnv) {
    for (const sch of this._compilations) {
      if (sameSchemaEnv(sch, schEnv))
        return sch;
    }
  }
  exports.getCompilingSchema = getCompilingSchema;
  function sameSchemaEnv(s1, s2) {
    return s1.schema === s2.schema && s1.root === s2.root && s1.baseId === s2.baseId;
  }
  function resolve(root, ref) {
    let sch;
    while (typeof (sch = this.refs[ref]) == "string")
      ref = sch;
    return sch || this.schemas[ref] || resolveSchema.call(this, root, ref);
  }
  function resolveSchema(root, ref) {
    const p = this.opts.uriResolver.parse(ref);
    const refPath = (0, resolve_1._getFullPath)(this.opts.uriResolver, p);
    let baseId = (0, resolve_1.getFullPath)(this.opts.uriResolver, root.baseId, undefined);
    if (Object.keys(root.schema).length > 0 && refPath === baseId) {
      return getJsonPointer.call(this, p, root);
    }
    const id = (0, resolve_1.normalizeId)(refPath);
    const schOrRef = this.refs[id] || this.schemas[id];
    if (typeof schOrRef == "string") {
      const sch = resolveSchema.call(this, root, schOrRef);
      if (typeof (sch === null || sch === undefined ? undefined : sch.schema) !== "object")
        return;
      return getJsonPointer.call(this, p, sch);
    }
    if (typeof (schOrRef === null || schOrRef === undefined ? undefined : schOrRef.schema) !== "object")
      return;
    if (!schOrRef.validate)
      compileSchema.call(this, schOrRef);
    if (id === (0, resolve_1.normalizeId)(ref)) {
      const { schema } = schOrRef;
      const { schemaId } = this.opts;
      const schId = schema[schemaId];
      if (schId)
        baseId = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, schId);
      return new SchemaEnv({ schema, schemaId, root, baseId });
    }
    return getJsonPointer.call(this, p, schOrRef);
  }
  exports.resolveSchema = resolveSchema;
  var PREVENT_SCOPE_CHANGE = new Set([
    "properties",
    "patternProperties",
    "enum",
    "dependencies",
    "definitions"
  ]);
  function getJsonPointer(parsedRef, { baseId, schema, root }) {
    var _a;
    if (((_a = parsedRef.fragment) === null || _a === undefined ? undefined : _a[0]) !== "/")
      return;
    for (const part of parsedRef.fragment.slice(1).split("/")) {
      if (typeof schema === "boolean")
        return;
      const partSchema = schema[(0, util_1.unescapeFragment)(part)];
      if (partSchema === undefined)
        return;
      schema = partSchema;
      const schId = typeof schema === "object" && schema[this.opts.schemaId];
      if (!PREVENT_SCOPE_CHANGE.has(part) && schId) {
        baseId = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, schId);
      }
    }
    let env;
    if (typeof schema != "boolean" && schema.$ref && !(0, util_1.schemaHasRulesButRef)(schema, this.RULES)) {
      const $ref = (0, resolve_1.resolveUrl)(this.opts.uriResolver, baseId, schema.$ref);
      env = resolveSchema.call(this, root, $ref);
    }
    const { schemaId } = this.opts;
    env = env || new SchemaEnv({ schema, schemaId, root, baseId });
    if (env.schema !== env.root.schema)
      return env;
    return;
  }
});

// node_modules/ajv/dist/refs/data.json
var require_data = __commonJS((exports, module) => {
  module.exports = {
    $id: "https://raw.githubusercontent.com/ajv-validator/ajv/master/lib/refs/data.json#",
    description: "Meta-schema for $data reference (JSON AnySchema extension proposal)",
    type: "object",
    required: ["$data"],
    properties: {
      $data: {
        type: "string",
        anyOf: [{ format: "relative-json-pointer" }, { format: "json-pointer" }]
      }
    },
    additionalProperties: false
  };
});

// node_modules/fast-uri/lib/utils.js
var require_utils = __commonJS((exports, module) => {
  var isUUID = RegExp.prototype.test.bind(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu);
  var isIPv4 = RegExp.prototype.test.bind(/^(?:(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]\d|\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d{2}|[1-9]\d|\d)$/u);
  var isPort = RegExp.prototype.test.bind(/^\d*$/u);
  var isHexPair = RegExp.prototype.test.bind(/^[\da-f]{2}$/iu);
  var isUnreserved = RegExp.prototype.test.bind(/^[\da-z\-._~]$/iu);
  var isPathCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:@/]$/u);
  var isQueryFragmentCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:@/?]$/u);
  var isUserinfoCharacter = RegExp.prototype.test.bind(/^[A-Za-z0-9\-._~!$&'()*+,;=:]$/u);
  var BYTE_HEX = new Array(256);
  {
    const HEX_DIGITS = "0123456789ABCDEF";
    for (let i = 0;i < 256; i++) {
      BYTE_HEX[i] = "%" + HEX_DIGITS[i >> 4] + HEX_DIGITS[i & 15];
    }
  }
  function percentEncodeNonAscii(cp) {
    if (cp < 2048) {
      return BYTE_HEX[192 | cp >> 6] + BYTE_HEX[128 | cp & 63];
    }
    if (cp < 65536) {
      return BYTE_HEX[224 | cp >> 12] + BYTE_HEX[128 | cp >> 6 & 63] + BYTE_HEX[128 | cp & 63];
    }
    return BYTE_HEX[240 | cp >> 18] + BYTE_HEX[128 | cp >> 12 & 63] + BYTE_HEX[128 | cp >> 6 & 63] + BYTE_HEX[128 | cp & 63];
  }
  function stringArrayToHexStripped(input) {
    let acc = "";
    let code = 0;
    let i = 0;
    for (i = 0;i < input.length; i++) {
      code = input[i].charCodeAt(0);
      if (code === 48) {
        continue;
      }
      if (!(code >= 48 && code <= 57 || code >= 65 && code <= 70 || code >= 97 && code <= 102)) {
        return "";
      }
      acc += input[i];
      break;
    }
    for (i += 1;i < input.length; i++) {
      code = input[i].charCodeAt(0);
      if (!(code >= 48 && code <= 57 || code >= 65 && code <= 70 || code >= 97 && code <= 102)) {
        return "";
      }
      acc += input[i];
    }
    return acc;
  }
  var isHextet = RegExp.prototype.test.bind(/^[\dA-Fa-f]{1,4}$/);
  var isIPvFuture = RegExp.prototype.test.bind(/^[vV][\dA-Fa-f]+\.[A-Za-z\d\-._~!$&'()*+,;=:]+$/);
  var isZoneCharacter = RegExp.prototype.test.bind(/^[A-Za-z\d\-._~]$/);
  var nonSimpleDomain = RegExp.prototype.test.bind(/[^!"$&'()*+,\-.;=_`a-z{}~]/u);
  function isZoneIdentifier(zone) {
    if (zone.length === 0)
      return false;
    for (let i = 0;i < zone.length; i++) {
      if (isZoneCharacter(zone[i]))
        continue;
      if (zone[i] === "%" && i + 2 < zone.length && isHexPair(zone.slice(i + 1, i + 3))) {
        i += 2;
        continue;
      }
      return false;
    }
    return true;
  }
  function compressIPv6ZeroRun(hextets) {
    let bestStart = -1;
    let bestLength = 0;
    let runStart = -1;
    let runLength = 0;
    for (let i = 0;i < hextets.length; i++) {
      if (hextets[i] === "0") {
        if (runStart === -1)
          runStart = i;
        runLength++;
        if (runLength > bestLength) {
          bestLength = runLength;
          bestStart = runStart;
        }
      } else {
        runStart = -1;
        runLength = 0;
      }
    }
    if (bestLength < 2)
      return hextets.join(":");
    const head = hextets.slice(0, bestStart).join(":");
    const tail = hextets.slice(bestStart + bestLength).join(":");
    return head + "::" + tail;
  }
  function normalizeIPv6Address(input) {
    const compression = input.indexOf("::");
    if (compression !== -1 && input.indexOf("::", compression + 1) !== -1)
      return;
    const left = compression === -1 ? input.split(":") : input.slice(0, compression).split(":");
    const right = compression === -1 ? [] : input.slice(compression + 2).split(":");
    if (compression !== -1) {
      if (left.length === 1 && left[0] === "")
        left.length = 0;
      if (right.length === 1 && right[0] === "")
        right.length = 0;
    }
    const parts = left.concat(right);
    let hextetCount = 0;
    for (let i = 0;i < parts.length; i++) {
      const part = parts[i];
      if (part === "")
        return;
      if (part.indexOf(".") !== -1) {
        if (i !== parts.length - 1 || compression !== -1 && right.length === 0 || !isIPv4(part))
          return;
        hextetCount += 2;
        continue;
      }
      if (!isHextet(part))
        return;
      parts[i] = parseInt(part, 16).toString(16);
      hextetCount++;
    }
    if (compression === -1) {
      if (hextetCount !== 8)
        return;
      return compressIPv6ZeroRun(parts);
    }
    if (hextetCount >= 8)
      return;
    const expanded = parts.slice(0, left.length);
    for (let i = hextetCount;i < 8; i++)
      expanded.push("0");
    for (let i = left.length;i < parts.length; i++)
      expanded.push(parts[i]);
    return compressIPv6ZeroRun(expanded);
  }
  function normalizeIPv6(host) {
    const bracketed = host[0] === "[" && host[host.length - 1] === "]";
    const hasBracket = host[0] === "[" || host[host.length - 1] === "]";
    if (hasBracket && !bracketed)
      return { host, isIPV6: false, error: true };
    let input = bracketed ? host.slice(1, -1) : host;
    if (bracketed && isIPvFuture(input)) {
      input = input.toLowerCase();
      return { host: `[${input}]`, escapedHost: input, isIPV6: false, isIPVFuture: true };
    }
    if (findToken(input, ":") < 2) {
      return { host, isIPV6: false, error: bracketed };
    }
    let zoneIdentifier = "";
    const zoneSeparator = input.indexOf("%");
    if (zoneSeparator !== -1) {
      const separatorLength = input.slice(zoneSeparator, zoneSeparator + 3).toLowerCase() === "%25" ? 3 : 1;
      zoneIdentifier = input.slice(zoneSeparator + separatorLength);
      if (!isZoneIdentifier(zoneIdentifier))
        return { host, isIPV6: false, error: true };
      input = input.slice(0, zoneSeparator);
    }
    const address = normalizeIPv6Address(input);
    if (address === undefined)
      return { host, isIPV6: false, error: true };
    return {
      host: address + (zoneIdentifier ? "%" + zoneIdentifier : ""),
      escapedHost: address + (zoneIdentifier ? "%25" + zoneIdentifier : ""),
      isIPV6: true
    };
  }
  function findToken(str, token) {
    let ind = 0;
    for (let i = 0;i < str.length; i++) {
      if (str[i] === token)
        ind++;
    }
    return ind;
  }
  function removeDotSegments(path) {
    let input = path;
    const output = [];
    let nextSlash = -1;
    let len = 0;
    while (len = input.length) {
      if (len === 1) {
        if (input === ".") {
          break;
        } else if (input === "/") {
          output.push("/");
          break;
        } else {
          output.push(input);
          break;
        }
      } else if (len === 2) {
        if (input[0] === ".") {
          if (input[1] === ".") {
            break;
          } else if (input[1] === "/") {
            input = input.slice(2);
            continue;
          }
        } else if (input[0] === "/") {
          if (input[1] === "." || input[1] === "/") {
            output.push("/");
            break;
          }
        }
      } else if (len === 3) {
        if (input === "/..") {
          if (output.length !== 0) {
            output.pop();
          }
          output.push("/");
          break;
        }
      }
      if (input[0] === ".") {
        if (input[1] === ".") {
          if (input[2] === "/") {
            input = input.slice(3);
            continue;
          }
        } else if (input[1] === "/") {
          input = input.slice(2);
          continue;
        }
      } else if (input[0] === "/") {
        if (input[1] === ".") {
          if (input[2] === "/") {
            input = input.slice(2);
            continue;
          } else if (input[2] === ".") {
            if (input[3] === "/") {
              input = input.slice(3);
              if (output.length !== 0) {
                output.pop();
              }
              continue;
            }
          }
        }
      }
      if ((nextSlash = input.indexOf("/", 1)) === -1) {
        output.push(input);
        break;
      } else {
        output.push(input.slice(0, nextSlash));
        input = input.slice(nextSlash);
      }
    }
    return output.join("");
  }
  function removeDotSegmentsRelative(path) {
    if (path === "" || path[0] === "/") {
      return removeDotSegments(path);
    }
    const segments = path.split("/");
    const last = segments.length - 1;
    const output = [];
    let trailingDirectory = false;
    for (let i = 0;i <= last; i++) {
      const segment = segments[i];
      if (segment === "." || segment === "..") {
        if (segment === "..") {
          if (output.length !== 0 && output[output.length - 1] !== "..") {
            output.pop();
          } else {
            output.push("..");
          }
        }
        trailingDirectory = i === last;
      } else {
        output.push(segment);
      }
    }
    if (trailingDirectory && output[output.length - 1] !== "..") {
      output.push("");
    }
    if (output.length === 0 || output[0] === "" || output[0].includes(":")) {
      output.unshift(".");
    }
    return output.join("/");
  }
  var HOST_DELIMS = { "@": "%40", "/": "%2F", "?": "%3F", "#": "%23", ":": "%3A" };
  var HOST_DELIM_RE = /[@/?#:]/g;
  var HOST_DELIM_NO_COLON_RE = /[@/?#]/g;
  function reescapeHostDelimiters(host, isIP) {
    const re = isIP ? HOST_DELIM_NO_COLON_RE : HOST_DELIM_RE;
    re.lastIndex = 0;
    return host.replace(re, (ch) => HOST_DELIMS[ch]);
  }
  function normalizePercentEncoding(input, decodeUnreserved = false) {
    if (input.indexOf("%") === -1) {
      return input;
    }
    let output = "";
    for (let i = 0;i < input.length; i++) {
      if (input[i] === "%" && i + 2 < input.length) {
        const hex = input.slice(i + 1, i + 3);
        if (isHexPair(hex)) {
          const normalizedHex = hex.toUpperCase();
          const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
          if (decodeUnreserved && isUnreserved(decoded)) {
            output += decoded;
          } else {
            output += "%" + normalizedHex;
          }
          i += 2;
          continue;
        }
      }
      output += input[i];
    }
    return output;
  }
  function normalizePathEncoding(input) {
    let output = "";
    for (let i = 0;i < input.length; i++) {
      const ch = input[i];
      if (ch === "%" && i + 2 < input.length) {
        const hex = input.slice(i + 1, i + 3);
        if (isHexPair(hex)) {
          const normalizedHex = hex.toUpperCase();
          const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
          if (decoded !== "." && isUnreserved(decoded)) {
            output += decoded;
          } else {
            output += "%" + normalizedHex;
          }
          i += 2;
          continue;
        }
      }
      if (isPathCharacter(ch)) {
        output += ch;
      } else {
        const code = input.charCodeAt(i);
        if (code < 128) {
          output += isEscapeSafe(code) ? ch : BYTE_HEX[code];
        } else if (code < 55296 || code > 57343) {
          output += percentEncodeNonAscii(code);
        } else if (code <= 56319 && i + 1 < input.length) {
          const low = input.charCodeAt(i + 1);
          if (low >= 56320 && low <= 57343) {
            output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
            i++;
          } else {
            output += percentEncodeNonAscii(65533);
          }
        } else {
          output += percentEncodeNonAscii(65533);
        }
      }
    }
    return output;
  }
  function serializePathEncoding(input, pathNoScheme = false) {
    let output = "";
    let firstSegment = pathNoScheme && input[0] !== "/";
    for (let i = 0;i < input.length; i++) {
      const ch = input[i];
      if (ch === "%" && i + 2 < input.length) {
        const hex = input.slice(i + 1, i + 3);
        if (isHexPair(hex)) {
          output += "%" + hex.toUpperCase();
          i += 2;
          continue;
        }
      }
      if (ch === "/") {
        firstSegment = false;
      }
      if (isPathCharacter(ch) && (ch !== ":" || !firstSegment)) {
        output += ch;
      } else {
        const code = input.charCodeAt(i);
        if (code < 128) {
          output += BYTE_HEX[code];
        } else if (code < 55296 || code > 57343) {
          output += percentEncodeNonAscii(code);
        } else if (code <= 56319 && i + 1 < input.length) {
          const low = input.charCodeAt(i + 1);
          if (low >= 56320 && low <= 57343) {
            output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
            i++;
          } else {
            output += percentEncodeNonAscii(65533);
          }
        } else {
          output += percentEncodeNonAscii(65533);
        }
      }
    }
    return output;
  }
  function encodeComponent(input, isAllowed) {
    let output = "";
    for (let i = 0;i < input.length; i++) {
      const ch = input[i];
      if (ch === "%" && i + 2 < input.length) {
        const hex = input.slice(i + 1, i + 3);
        if (isHexPair(hex)) {
          output += "%" + hex.toUpperCase();
          i += 2;
          continue;
        }
      }
      if (isAllowed(ch)) {
        output += ch;
      } else {
        const code = input.charCodeAt(i);
        if (code < 128) {
          output += BYTE_HEX[code];
        } else if (code < 55296 || code > 57343) {
          output += percentEncodeNonAscii(code);
        } else if (code <= 56319 && i + 1 < input.length) {
          const low = input.charCodeAt(i + 1);
          if (low >= 56320 && low <= 57343) {
            output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
            i++;
          } else {
            output += percentEncodeNonAscii(65533);
          }
        } else {
          output += percentEncodeNonAscii(65533);
        }
      }
    }
    return output;
  }
  function encodeUserinfo(input) {
    return encodeComponent(input, isUserinfoCharacter);
  }
  function encodeQuery(input) {
    return encodeComponent(input, isQueryFragmentCharacter);
  }
  function encodeFragment(input) {
    return encodeComponent(input, isQueryFragmentCharacter);
  }
  function isEscapeSafe(cp) {
    return cp >= 48 && cp <= 57 || cp >= 65 && cp <= 90 || cp >= 97 && cp <= 122 || cp === 42 || cp === 43 || cp === 45 || cp === 46 || cp === 47 || cp === 64 || cp === 95;
  }
  function normalizeQueryFragmentEncoding(input) {
    let output = "";
    for (let i = 0;i < input.length; i++) {
      const ch = input[i];
      if (ch === "%" && i + 2 < input.length) {
        const hex = input.slice(i + 1, i + 3);
        if (isHexPair(hex)) {
          const normalizedHex = hex.toUpperCase();
          const decoded = String.fromCharCode(parseInt(normalizedHex, 16));
          if (isUnreserved(decoded)) {
            output += decoded;
          } else {
            output += "%" + normalizedHex;
          }
          i += 2;
          continue;
        }
      }
      if (isQueryFragmentCharacter(ch)) {
        output += ch;
      } else {
        const code = input.charCodeAt(i);
        if (code < 128) {
          output += isEscapeSafe(code) ? ch : BYTE_HEX[code];
        } else if (code < 55296 || code > 57343) {
          output += percentEncodeNonAscii(code);
        } else if (code <= 56319 && i + 1 < input.length) {
          const low = input.charCodeAt(i + 1);
          if (low >= 56320 && low <= 57343) {
            output += percentEncodeNonAscii(65536 + (code - 55296 << 10) + (low - 56320));
            i++;
          } else {
            output += percentEncodeNonAscii(65533);
          }
        } else {
          output += percentEncodeNonAscii(65533);
        }
      }
    }
    return output;
  }
  function escapePreservingEscapes(input) {
    let output = "";
    for (let i = 0;i < input.length; i++) {
      if (input[i] === "%" && i + 2 < input.length) {
        const hex = input.slice(i + 1, i + 3);
        if (isHexPair(hex)) {
          output += "%" + hex.toUpperCase();
          i += 2;
          continue;
        }
      }
      output += escape(input[i]);
    }
    return output;
  }
  function recomposeAuthority(component) {
    const uriTokens = [];
    if (component.userinfo !== undefined) {
      uriTokens.push(encodeUserinfo(component.userinfo));
      uriTokens.push("@");
    }
    if (component.host !== undefined) {
      let host = component.host;
      if (!isIPv4(host)) {
        let ipV6res = normalizeIPv6(host);
        if (ipV6res.isIPV6 !== true && ipV6res.isIPVFuture !== true) {
          host = normalizePercentEncoding(host, true);
          ipV6res = normalizeIPv6(host);
        }
        if (ipV6res.isIPV6 === true || ipV6res.isIPVFuture === true) {
          host = `[${ipV6res.escapedHost}]`;
        } else {
          host = reescapeHostDelimiters(host, false);
        }
      }
      uriTokens.push(host);
    }
    if (typeof component.port === "number" || typeof component.port === "string") {
      const port = String(component.port);
      if (!isPort(port)) {
        throw new TypeError("URI port is malformed.");
      }
      uriTokens.push(":");
      uriTokens.push(port);
    }
    return uriTokens.length ? uriTokens.join("") : undefined;
  }
  module.exports = {
    nonSimpleDomain,
    recomposeAuthority,
    reescapeHostDelimiters,
    normalizePercentEncoding,
    normalizePathEncoding,
    serializePathEncoding,
    normalizeQueryFragmentEncoding,
    encodeUserinfo,
    encodeQuery,
    encodeFragment,
    escapePreservingEscapes,
    removeDotSegments,
    removeDotSegmentsRelative,
    isIPv4,
    isUUID,
    normalizeIPv6,
    stringArrayToHexStripped
  };
});

// node_modules/fast-uri/lib/schemes.js
var require_schemes = __commonJS((exports, module) => {
  var { isUUID } = require_utils();
  var URN_REG = /^([\da-z][\d\-a-z]{0,31}):((?:[\w!$'()*+,\-./:;=@]|%[\da-f]{2})+)$/iu;
  var supportedSchemeNames = [
    "http",
    "https",
    "ws",
    "wss",
    "urn",
    "urn:uuid"
  ];
  function isValidSchemeName(name) {
    return supportedSchemeNames.indexOf(name) !== -1;
  }
  function wsIsSecure(wsComponent) {
    if (wsComponent.secure === true) {
      return true;
    } else if (wsComponent.secure === false) {
      return false;
    } else if (wsComponent.scheme) {
      return wsComponent.scheme.length === 3 && (wsComponent.scheme[0] === "w" || wsComponent.scheme[0] === "W") && (wsComponent.scheme[1] === "s" || wsComponent.scheme[1] === "S") && (wsComponent.scheme[2] === "s" || wsComponent.scheme[2] === "S");
    } else {
      return false;
    }
  }
  function httpParse(component) {
    if (!component.host) {
      component.error = component.error || "HTTP URIs must have a host.";
    }
    return component;
  }
  function httpSerialize(component) {
    const secure = String(component.scheme).toLowerCase() === "https";
    if (component.port === (secure ? 443 : 80) || component.port === "") {
      component.port = undefined;
    }
    if (!component.path) {
      component.path = "/";
    }
    return component;
  }
  function wsParse(wsComponent) {
    wsComponent.secure = wsIsSecure(wsComponent);
    wsComponent.resourceName = (wsComponent.path || "/") + (wsComponent.query ? "?" + wsComponent.query : "");
    wsComponent.path = undefined;
    wsComponent.query = undefined;
    return wsComponent;
  }
  function wsSerialize(wsComponent) {
    if (wsComponent.port === (wsIsSecure(wsComponent) ? 443 : 80) || wsComponent.port === "") {
      wsComponent.port = undefined;
    }
    if (typeof wsComponent.secure === "boolean") {
      wsComponent.scheme = wsComponent.secure ? "wss" : "ws";
      wsComponent.secure = undefined;
    }
    if (wsComponent.resourceName) {
      const queryIndex = wsComponent.resourceName.indexOf("?");
      const path = queryIndex === -1 ? wsComponent.resourceName : wsComponent.resourceName.slice(0, queryIndex);
      wsComponent.path = path && path !== "/" ? path : undefined;
      wsComponent.query = queryIndex === -1 ? undefined : wsComponent.resourceName.slice(queryIndex + 1);
      wsComponent.resourceName = undefined;
    }
    wsComponent.fragment = undefined;
    return wsComponent;
  }
  function urnParse(urnComponent, options) {
    if (!urnComponent.path) {
      urnComponent.error = "URN can not be parsed";
      return urnComponent;
    }
    const matches = urnComponent.path.match(URN_REG);
    if (matches && matches[0] === urnComponent.path) {
      const scheme = options.scheme || urnComponent.scheme || "urn";
      urnComponent.nid = matches[1].toLowerCase();
      urnComponent.nss = matches[2];
      const urnScheme = `${scheme}:${options.nid || urnComponent.nid}`;
      const schemeHandler = getSchemeHandler(urnScheme);
      urnComponent.path = undefined;
      if (schemeHandler) {
        urnComponent = schemeHandler.parse(urnComponent, options);
      }
    } else {
      urnComponent.error = urnComponent.error || "URN can not be parsed.";
    }
    return urnComponent;
  }
  function urnSerialize(urnComponent, options) {
    if (urnComponent.nid === undefined) {
      throw new Error("URN without nid cannot be serialized");
    }
    const scheme = options.scheme || urnComponent.scheme || "urn";
    const nid = urnComponent.nid.toLowerCase();
    const urnScheme = `${scheme}:${options.nid || nid}`;
    const schemeHandler = getSchemeHandler(urnScheme);
    if (schemeHandler) {
      urnComponent = schemeHandler.serialize(urnComponent, options);
    }
    const uriComponent = urnComponent;
    const nss = urnComponent.nss;
    uriComponent.path = `${nid || options.nid}:${nss}`;
    options.skipEscape = true;
    return uriComponent;
  }
  function urnuuidParse(urnComponent, options) {
    const uuidComponent = urnComponent;
    uuidComponent.uuid = uuidComponent.nss;
    uuidComponent.nss = undefined;
    if (!options.tolerant && (!uuidComponent.uuid || !isUUID(uuidComponent.uuid))) {
      uuidComponent.error = uuidComponent.error || "UUID is not valid.";
    }
    return uuidComponent;
  }
  function urnuuidSerialize(uuidComponent) {
    const urnComponent = uuidComponent;
    urnComponent.nss = (uuidComponent.uuid || "").toLowerCase();
    return urnComponent;
  }
  var http = {
    scheme: "http",
    domainHost: true,
    parse: httpParse,
    serialize: httpSerialize
  };
  var https = {
    scheme: "https",
    domainHost: http.domainHost,
    parse: httpParse,
    serialize: httpSerialize
  };
  var ws = {
    scheme: "ws",
    domainHost: true,
    parse: wsParse,
    serialize: wsSerialize
  };
  var wss = {
    scheme: "wss",
    domainHost: ws.domainHost,
    parse: ws.parse,
    serialize: ws.serialize
  };
  var urn = {
    scheme: "urn",
    parse: urnParse,
    serialize: urnSerialize,
    skipNormalize: true
  };
  var urnuuid = {
    scheme: "urn:uuid",
    parse: urnuuidParse,
    serialize: urnuuidSerialize,
    skipNormalize: true
  };
  var SCHEMES = {
    http,
    https,
    ws,
    wss,
    urn,
    "urn:uuid": urnuuid
  };
  Object.setPrototypeOf(SCHEMES, null);
  function getSchemeHandler(scheme) {
    return scheme && (SCHEMES[scheme] || SCHEMES[scheme.toLowerCase()]) || undefined;
  }
  module.exports = {
    wsIsSecure,
    SCHEMES,
    isValidSchemeName,
    getSchemeHandler
  };
});

// node_modules/fast-uri/index.js
var require_fast_uri = __commonJS((exports, module) => {
  var { normalizeIPv6, removeDotSegments, removeDotSegmentsRelative, recomposeAuthority, normalizePercentEncoding, normalizePathEncoding, serializePathEncoding, normalizeQueryFragmentEncoding, encodeQuery, encodeFragment, reescapeHostDelimiters, isIPv4, nonSimpleDomain } = require_utils();
  var { SCHEMES, getSchemeHandler } = require_schemes();
  var VALID_SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*$/u;
  var MALFORMED_SCHEME_ERROR = "URI scheme is malformed.";
  var MALFORMED_HOST_ERROR = "URI host is malformed.";
  var FORBIDDEN_DOMAIN_HOST_CHARACTER = /[\0-\x20"#/:<>?@[\\\]^`{|}\x7F]/u;
  function validateScheme(scheme) {
    const stringScheme = String(scheme);
    if (!VALID_SCHEME.test(stringScheme)) {
      throw new TypeError(MALFORMED_SCHEME_ERROR);
    }
    return stringScheme;
  }
  function normalize(uri, options) {
    if (typeof uri === "string") {
      uri = normalizeString(uri, options);
    } else if (typeof uri === "object") {
      uri = parse(serialize(uri, options), options);
    }
    return uri;
  }
  function resolve(baseURI, relativeURI, options) {
    const schemelessOptions = options ? Object.assign({ scheme: "null" }, options) : { scheme: "null" };
    const {
      parsed: baseParsed,
      malformedAuthorityOrPort: baseMalformed,
      malformedPercentEncoding: baseMalformedPercentEncoding,
      malformedSchemeSpecific: baseMalformedSchemeSpecific,
      malformedHost: baseMalformedHost,
      malformedScheme: baseMalformedScheme
    } = parseWithStatus(baseURI, schemelessOptions);
    const {
      parsed: relativeParsed,
      malformedAuthorityOrPort: relativeMalformed,
      malformedPercentEncoding: relativeMalformedPercentEncoding,
      malformedSchemeSpecific: relativeMalformedSchemeSpecific,
      malformedHost: relativeMalformedHost,
      malformedScheme: relativeMalformedScheme
    } = parseWithStatus(relativeURI, schemelessOptions);
    if (baseMalformed || relativeMalformed || baseMalformedPercentEncoding || relativeMalformedPercentEncoding || baseMalformedSchemeSpecific || relativeMalformedSchemeSpecific || baseMalformedHost || relativeMalformedHost || baseMalformedScheme || relativeMalformedScheme) {
      throw new Error(baseParsed.error || relativeParsed.error || "URI is malformed.");
    }
    const resolved = resolveComponent(baseParsed, relativeParsed, schemelessOptions, true);
    const resolvedSchemeHandler = getSchemeHandler(options && options.scheme || resolved.scheme);
    const resolvedHost = resolved.host;
    const resolvedHostIsIP = resolvedHost !== undefined && resolvedHost !== "" && (isIPv4(resolvedHost) || normalizeIPv6(resolvedHost).isIPV6);
    if (hasForbiddenDomainHost(resolved, options || {}, resolvedSchemeHandler, resolvedHostIsIP)) {
      throw new Error(MALFORMED_HOST_ERROR);
    }
    canonicalizeHost(resolved, options || {}, resolvedSchemeHandler, resolvedHostIsIP);
    const encodedASCIIHost = resolvedHost && resolvedHost.indexOf("%") !== -1 && !/\P{ASCII}/u.test(resolvedHost);
    if (resolved.error && !encodedASCIIHost) {
      throw new Error(resolved.error);
    }
    schemelessOptions.skipEscape = true;
    return serialize(resolved, schemelessOptions);
  }
  function resolveComponent(base, relative, options, skipNormalization) {
    const target = {};
    if (!skipNormalization) {
      base = parse(serialize(base, options), options);
      relative = parse(serialize(relative, options), options);
    }
    options = options || {};
    if (!options.tolerant && relative.scheme) {
      target.scheme = relative.scheme;
      target.userinfo = relative.userinfo;
      target.host = relative.host;
      target.port = relative.port;
      target.path = removeDotSegments(relative.path || "");
      target.query = relative.query;
    } else {
      if (relative.userinfo !== undefined || relative.host !== undefined || relative.port !== undefined) {
        target.userinfo = relative.userinfo;
        target.host = relative.host;
        target.port = relative.port;
        target.path = removeDotSegments(relative.path || "");
        target.query = relative.query;
      } else {
        if (!relative.path) {
          target.path = base.path;
          if (relative.query !== undefined) {
            target.query = relative.query;
          } else {
            target.query = base.query;
          }
        } else {
          if (relative.path[0] === "/") {
            target.path = removeDotSegments(relative.path);
          } else {
            const baseHasAuthority = base.userinfo !== undefined || base.host !== undefined || base.port !== undefined;
            if (baseHasAuthority && !base.path) {
              target.path = "/" + relative.path;
            } else if (!base.path) {
              target.path = relative.path;
            } else {
              target.path = base.path.slice(0, base.path.lastIndexOf("/") + 1) + relative.path;
            }
            target.path = base.scheme === undefined && !baseHasAuthority && target.path[0] !== "/" ? removeDotSegmentsRelative(target.path) : removeDotSegments(target.path);
          }
          target.query = relative.query;
        }
        target.userinfo = base.userinfo;
        target.host = base.host;
        target.port = base.port;
      }
      target.scheme = base.scheme;
    }
    target.fragment = relative.fragment;
    return target;
  }
  function equal(uriA, uriB, options) {
    const normalizedA = normalizeComparableURI(uriA, options);
    const normalizedB = normalizeComparableURI(uriB, options);
    return normalizedA !== undefined && normalizedB !== undefined && normalizedA === normalizedB;
  }
  function serialize(cmpts, opts) {
    const component = {
      host: cmpts.host,
      scheme: cmpts.scheme,
      userinfo: cmpts.userinfo,
      port: cmpts.port,
      path: cmpts.path,
      query: cmpts.query,
      nid: cmpts.nid,
      nss: cmpts.nss,
      uuid: cmpts.uuid,
      fragment: cmpts.fragment,
      reference: cmpts.reference,
      resourceName: cmpts.resourceName,
      secure: cmpts.secure,
      error: ""
    };
    const options = Object.assign({}, opts);
    const uriTokens = [];
    if (component.scheme) {
      component.scheme = validateScheme(component.scheme);
    }
    const schemeHandler = getSchemeHandler(options.scheme || component.scheme);
    if (schemeHandler && schemeHandler.serialize)
      schemeHandler.serialize(component, options);
    const hasAuthority = component.userinfo !== undefined || component.host !== undefined || component.port !== undefined;
    const schemelessReference = (component.scheme === undefined || options.reference === "suffix") && !hasAuthority;
    const pathNoScheme = !options.skipEscape && schemelessReference;
    if (component.path !== undefined) {
      if (!options.skipEscape) {
        component.path = serializePathEncoding(component.path, pathNoScheme);
      } else {
        component.path = normalizePercentEncoding(component.path);
      }
    }
    if (options.reference !== "suffix" && component.scheme) {
      component.scheme = validateScheme(component.scheme);
      uriTokens.push(component.scheme, ":");
    }
    const authority = recomposeAuthority(component);
    if (authority !== undefined) {
      if (options.reference !== "suffix") {
        uriTokens.push("//");
      }
      uriTokens.push(authority);
      if (component.path && component.path[0] !== "/") {
        uriTokens.push("/");
      }
    }
    if (component.path !== undefined) {
      let s = component.path;
      if (!options.absolutePath && (!schemeHandler || !schemeHandler.absolutePath)) {
        s = schemelessReference && s[0] !== "/" ? removeDotSegmentsRelative(s) : removeDotSegments(s);
      }
      if (schemelessReference) {
        s = serializePathEncoding(s, true);
      }
      if (authority === undefined && s[0] === "/" && s[1] === "/") {
        s = "/%2F" + s.slice(2);
      }
      uriTokens.push(s);
    }
    if (component.query !== undefined) {
      uriTokens.push("?", encodeQuery(component.query));
    }
    if (component.fragment !== undefined) {
      uriTokens.push("#", encodeFragment(component.fragment));
    }
    return uriTokens.join("");
  }
  var URI_PARSE = /^(?:([^#/:?]+):)?(?:\/\/((?:([^#/?@]*)@)?(\[[^#/?\]]+\]|[^#/:?]*)(?::(\d*))?))?([^#?]*)(?:\?([^#]*))?(?:#((?:.|[\n\r])*))?/u;
  var AUTHORITY_PREFIX = /^(?:[^#/:?]+:)?\/\/([^/?#]*)/;
  var AUTHORITY_INTRODUCER_REGION = /^(?:[^#/:?]+:)?([/\\\t\n\r]*)/;
  function getParseError(parsed, matches) {
    if (matches[2] !== undefined && parsed.path && parsed.path[0] !== "/") {
      return 'URI path must start with "/" when authority is present.';
    }
    if (typeof parsed.port === "number" && (parsed.port < 0 || parsed.port > 65535)) {
      return "URI port is malformed.";
    }
    return;
  }
  function hasMalformedPercentEncoding(component) {
    if (component === undefined)
      return false;
    let percent = component.indexOf("%");
    while (percent !== -1) {
      if (percent + 2 >= component.length || !/^[\da-f]{2}$/iu.test(component.slice(percent + 1, percent + 3))) {
        return true;
      }
      percent = component.indexOf("%", percent + 3);
    }
    return false;
  }
  function isIPLiteral(host) {
    return host[0] === "[" && host[host.length - 1] === "]";
  }
  function hasMalformedComponentPercentEncoding(matches) {
    const host = matches[4];
    return hasMalformedPercentEncoding(matches[3]) || host !== undefined && !isIPLiteral(host) && hasMalformedPercentEncoding(host) || hasMalformedPercentEncoding(matches[6]) || hasMalformedPercentEncoding(matches[7]) || hasMalformedPercentEncoding(matches[8]);
  }
  function canonicalizeHost(parsed, options, schemeHandler, isIP) {
    if (hasForbiddenDomainHost(parsed, options, schemeHandler, isIP)) {
      parsed.error = parsed.error || MALFORMED_HOST_ERROR;
      return true;
    }
    if (!options.unicodeSupport && (!schemeHandler || !schemeHandler.unicodeSupport) && parsed.host && !isIPLiteral(parsed.host) && (options.domainHost || schemeHandler && schemeHandler.domainHost) && isIP === false && nonSimpleDomain(parsed.host)) {
      let url;
      try {
        url = new URL("http://" + parsed.host);
      } catch (e) {
        parsed.error = parsed.error || "Host's domain name can not be converted to ASCII: " + e;
        return true;
      }
      if (!isHostOnlyURL(url)) {
        parsed.error = parsed.error || MALFORMED_HOST_ERROR;
        return true;
      }
      parsed.host = url.hostname;
    }
    return false;
  }
  function hasForbiddenDomainHost(parsed, options, schemeHandler, isIP) {
    return Boolean(parsed.host && isIP === false && !isIPLiteral(parsed.host) && (options.domainHost || schemeHandler && schemeHandler.domainHost) && FORBIDDEN_DOMAIN_HOST_CHARACTER.test(parsed.host));
  }
  function isHostOnlyURL(url) {
    return url.username === "" && url.password === "" && url.port === "" && url.pathname === "/" && url.search === "" && url.hash === "" && url.hostname !== "";
  }
  function parseWithStatus(uri, opts) {
    const options = Object.assign({}, opts);
    const parsed = {
      scheme: undefined,
      userinfo: undefined,
      host: "",
      port: undefined,
      path: "",
      query: undefined,
      fragment: undefined
    };
    let malformedAuthorityOrPort = false;
    let malformedPercentEncoding = false;
    let malformedSchemeSpecific = false;
    let malformedHost = false;
    let malformedIPLiteral = false;
    let malformedScheme = false;
    let isIP = false;
    if (options.reference === "suffix") {
      if (options.scheme) {
        uri = options.scheme + ":" + uri;
      } else {
        uri = "//" + uri;
      }
    }
    const authorityMatch = uri.match(AUTHORITY_PREFIX);
    if (authorityMatch !== null && authorityMatch[1].indexOf("\\") !== -1) {
      parsed.error = "URI authority must not contain a literal backslash.";
      malformedAuthorityOrPort = true;
    }
    const introducerMatch = uri.match(AUTHORITY_INTRODUCER_REGION);
    if (introducerMatch !== null) {
      const region = introducerMatch[1];
      const normalizedRegion = region.replace(/[\t\n\r]/g, "");
      if (normalizedRegion.length >= 2) {
        if (normalizedRegion.slice(0, 2) !== "//") {
          parsed.error = parsed.error || "URI authority must not contain a literal backslash.";
          malformedAuthorityOrPort = true;
        } else if (region.length !== normalizedRegion.length) {
          parsed.error = parsed.error || "URI authority introducer must not contain whitespace.";
          malformedAuthorityOrPort = true;
        }
      }
    }
    const matches = uri.match(URI_PARSE);
    if (matches) {
      parsed.scheme = matches[1];
      parsed.userinfo = matches[3];
      parsed.host = matches[4];
      parsed.port = parseInt(matches[5], 10);
      parsed.path = matches[6] || "";
      parsed.query = matches[7];
      parsed.fragment = matches[8];
      if (parsed.scheme !== undefined) {
        if (VALID_SCHEME.test(parsed.scheme)) {
          parsed.scheme = parsed.scheme.toLowerCase();
        } else {
          parsed.error = parsed.error || MALFORMED_SCHEME_ERROR;
          malformedScheme = true;
        }
      }
      malformedPercentEncoding = hasMalformedComponentPercentEncoding(matches);
      if (malformedPercentEncoding) {
        parsed.error = parsed.error || "URI contains malformed percent-encoding.";
      }
      if (isNaN(parsed.port)) {
        parsed.port = matches[5];
      }
      const parseError = getParseError(parsed, matches);
      if (parseError !== undefined) {
        parsed.error = parsed.error || parseError;
        malformedAuthorityOrPort = true;
      }
      if (parsed.host) {
        const ipv4result = isIPv4(parsed.host);
        if (ipv4result === false) {
          const bracketedIPLiteral = isIPLiteral(parsed.host);
          const hasIPLiteralBracket = parsed.host.indexOf("[") !== -1 || parsed.host.indexOf("]") !== -1;
          const ipv6result = normalizeIPv6(parsed.host);
          isIP = ipv6result.isIPV6 || ipv6result.isIPVFuture === true;
          malformedIPLiteral = hasIPLiteralBracket && (!bracketedIPLiteral || ipv6result.error === true);
          parsed.host = isIP ? ipv6result.host : ipv6result.host.toLowerCase();
          if (malformedIPLiteral) {
            parsed.error = parsed.error || MALFORMED_HOST_ERROR;
            malformedAuthorityOrPort = true;
          }
        } else {
          isIP = true;
        }
      }
      if (parsed.scheme === undefined && parsed.userinfo === undefined && parsed.host === undefined && parsed.port === undefined && parsed.query === undefined && !parsed.path) {
        parsed.reference = "same-document";
      } else if (parsed.scheme === undefined) {
        parsed.reference = "relative";
      } else if (parsed.fragment === undefined) {
        parsed.reference = "absolute";
      } else {
        parsed.reference = "uri";
      }
      if (options.reference && options.reference !== "suffix" && options.reference !== parsed.reference) {
        parsed.error = parsed.error || "URI is not a " + options.reference + " reference.";
      }
      const schemeHandler = getSchemeHandler(options.scheme || parsed.scheme);
      if (!malformedIPLiteral) {
        malformedHost = canonicalizeHost(parsed, options, schemeHandler, isIP);
      }
      if (uri.indexOf("%") !== -1 && parsed.host !== undefined && !malformedIPLiteral) {
        let host = isIP ? parsed.host : normalizePercentEncoding(parsed.host, true);
        if (!isIP) {
          host = normalizePercentEncoding(host.toLowerCase());
        }
        parsed.host = isIP || options.scheme !== "null" ? reescapeHostDelimiters(host, isIP) : host;
      }
      if (!schemeHandler || schemeHandler && !schemeHandler.skipNormalize) {
        if (parsed.path) {
          parsed.path = normalizePathEncoding(parsed.path);
        }
        if (parsed.query) {
          parsed.query = normalizeQueryFragmentEncoding(parsed.query);
        }
        if (parsed.fragment) {
          parsed.fragment = normalizeQueryFragmentEncoding(parsed.fragment);
        }
      }
      if (schemeHandler && schemeHandler.parse) {
        schemeHandler.parse(parsed, options);
        if (schemeHandler === SCHEMES.urn && parsed.nid === undefined) {
          malformedSchemeSpecific = true;
        }
      }
    } else {
      parsed.error = parsed.error || "URI can not be parsed.";
    }
    return { parsed, malformedAuthorityOrPort, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme };
  }
  function parse(uri, opts) {
    return parseWithStatus(uri, opts).parsed;
  }
  function normalizeString(uri, opts) {
    return normalizeStringWithStatus(uri, opts).normalized;
  }
  function normalizeStringWithStatus(uri, opts) {
    const { parsed, malformedAuthorityOrPort, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme } = parseWithStatus(uri, opts);
    return {
      normalized: malformedAuthorityOrPort || malformedPercentEncoding || malformedSchemeSpecific || malformedHost || malformedScheme ? uri : serialize(parsed, opts),
      malformedAuthorityOrPort,
      malformedPercentEncoding,
      malformedSchemeSpecific,
      malformedHost,
      malformedScheme
    };
  }
  function normalizeComparableURI(uri, opts) {
    if (typeof uri !== "string" && typeof uri !== "object") {
      return;
    }
    let value;
    try {
      value = typeof uri === "string" ? uri : serialize(uri, opts);
    } catch {
      return;
    }
    const { normalized, malformedAuthorityOrPort, malformedPercentEncoding, malformedSchemeSpecific, malformedHost, malformedScheme } = normalizeStringWithStatus(value, opts);
    return malformedAuthorityOrPort || malformedPercentEncoding || malformedSchemeSpecific || malformedHost || malformedScheme ? undefined : normalized;
  }
  var fastUri = {
    SCHEMES,
    normalize,
    resolve,
    resolveComponent,
    equal,
    serialize,
    parse
  };
  module.exports = fastUri;
  module.exports.default = fastUri;
  module.exports.fastUri = fastUri;
});

// node_modules/ajv/dist/runtime/uri.js
var require_uri = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var uri = require_fast_uri();
  uri.code = 'require("ajv/dist/runtime/uri").default';
  exports.default = uri;
});

// node_modules/ajv/dist/core.js
var require_core = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.CodeGen = exports.Name = exports.nil = exports.stringify = exports.str = exports._ = exports.KeywordCxt = undefined;
  var validate_1 = require_validate();
  Object.defineProperty(exports, "KeywordCxt", { enumerable: true, get: function() {
    return validate_1.KeywordCxt;
  } });
  var codegen_1 = require_codegen();
  Object.defineProperty(exports, "_", { enumerable: true, get: function() {
    return codegen_1._;
  } });
  Object.defineProperty(exports, "str", { enumerable: true, get: function() {
    return codegen_1.str;
  } });
  Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
    return codegen_1.stringify;
  } });
  Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
    return codegen_1.nil;
  } });
  Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
    return codegen_1.Name;
  } });
  Object.defineProperty(exports, "CodeGen", { enumerable: true, get: function() {
    return codegen_1.CodeGen;
  } });
  var validation_error_1 = require_validation_error();
  var ref_error_1 = require_ref_error();
  var rules_1 = require_rules();
  var compile_1 = require_compile();
  var codegen_2 = require_codegen();
  var resolve_1 = require_resolve();
  var dataType_1 = require_dataType();
  var util_1 = require_util();
  var $dataRefSchema = require_data();
  var uri_1 = require_uri();
  var defaultRegExp = (str, flags) => new RegExp(str, flags);
  defaultRegExp.code = "new RegExp";
  var META_IGNORE_OPTIONS = ["removeAdditional", "useDefaults", "coerceTypes"];
  var EXT_SCOPE_NAMES = new Set([
    "validate",
    "serialize",
    "parse",
    "wrapper",
    "root",
    "schema",
    "keyword",
    "pattern",
    "formats",
    "validate$data",
    "func",
    "obj",
    "Error"
  ]);
  var removedOptions = {
    errorDataPath: "",
    format: "`validateFormats: false` can be used instead.",
    nullable: '"nullable" keyword is supported by default.',
    jsonPointers: "Deprecated jsPropertySyntax can be used instead.",
    extendRefs: "Deprecated ignoreKeywordsWithRef can be used instead.",
    missingRefs: "Pass empty schema with $id that should be ignored to ajv.addSchema.",
    processCode: "Use option `code: {process: (code, schemaEnv: object) => string}`",
    sourceCode: "Use option `code: {source: true}`",
    strictDefaults: "It is default now, see option `strict`.",
    strictKeywords: "It is default now, see option `strict`.",
    uniqueItems: '"uniqueItems" keyword is always validated.',
    unknownFormats: "Disable strict mode or pass `true` to `ajv.addFormat` (or `formats` option).",
    cache: "Map is used as cache, schema object as key.",
    serialize: "Map is used as cache, schema object as key.",
    ajvErrors: "It is default now."
  };
  var deprecatedOptions = {
    ignoreKeywordsWithRef: "",
    jsPropertySyntax: "",
    unicode: '"minLength"/"maxLength" account for unicode characters by default.'
  };
  var MAX_EXPRESSION = 200;
  function requiredOptions(o) {
    var _a, _b, _c, _d, _e, _f, _g, _h, _j, _k, _l, _m, _o, _p, _q, _r, _s, _t, _u, _v, _w, _x, _y, _z, _0;
    const s = o.strict;
    const _optz = (_a = o.code) === null || _a === undefined ? undefined : _a.optimize;
    const optimize = _optz === true || _optz === undefined ? 1 : _optz || 0;
    const regExp = (_c = (_b = o.code) === null || _b === undefined ? undefined : _b.regExp) !== null && _c !== undefined ? _c : defaultRegExp;
    const uriResolver = (_d = o.uriResolver) !== null && _d !== undefined ? _d : uri_1.default;
    return {
      strictSchema: (_f = (_e = o.strictSchema) !== null && _e !== undefined ? _e : s) !== null && _f !== undefined ? _f : true,
      strictNumbers: (_h = (_g = o.strictNumbers) !== null && _g !== undefined ? _g : s) !== null && _h !== undefined ? _h : true,
      strictTypes: (_k = (_j = o.strictTypes) !== null && _j !== undefined ? _j : s) !== null && _k !== undefined ? _k : "log",
      strictTuples: (_m = (_l = o.strictTuples) !== null && _l !== undefined ? _l : s) !== null && _m !== undefined ? _m : "log",
      strictRequired: (_p = (_o = o.strictRequired) !== null && _o !== undefined ? _o : s) !== null && _p !== undefined ? _p : false,
      code: o.code ? { ...o.code, optimize, regExp } : { optimize, regExp },
      loopRequired: (_q = o.loopRequired) !== null && _q !== undefined ? _q : MAX_EXPRESSION,
      loopEnum: (_r = o.loopEnum) !== null && _r !== undefined ? _r : MAX_EXPRESSION,
      meta: (_s = o.meta) !== null && _s !== undefined ? _s : true,
      messages: (_t = o.messages) !== null && _t !== undefined ? _t : true,
      inlineRefs: (_u = o.inlineRefs) !== null && _u !== undefined ? _u : true,
      schemaId: (_v = o.schemaId) !== null && _v !== undefined ? _v : "$id",
      addUsedSchema: (_w = o.addUsedSchema) !== null && _w !== undefined ? _w : true,
      validateSchema: (_x = o.validateSchema) !== null && _x !== undefined ? _x : true,
      validateFormats: (_y = o.validateFormats) !== null && _y !== undefined ? _y : true,
      unicodeRegExp: (_z = o.unicodeRegExp) !== null && _z !== undefined ? _z : true,
      int32range: (_0 = o.int32range) !== null && _0 !== undefined ? _0 : true,
      uriResolver
    };
  }

  class Ajv {
    constructor(opts = {}) {
      this.schemas = {};
      this.refs = {};
      this.formats = Object.create(null);
      this._compilations = new Set;
      this._loading = {};
      this._cache = new Map;
      opts = this.opts = { ...opts, ...requiredOptions(opts) };
      const { es5, lines } = this.opts.code;
      this.scope = new codegen_2.ValueScope({ scope: {}, prefixes: EXT_SCOPE_NAMES, es5, lines });
      this.logger = getLogger(opts.logger);
      const formatOpt = opts.validateFormats;
      opts.validateFormats = false;
      this.RULES = (0, rules_1.getRules)();
      checkOptions.call(this, removedOptions, opts, "NOT SUPPORTED");
      checkOptions.call(this, deprecatedOptions, opts, "DEPRECATED", "warn");
      this._metaOpts = getMetaSchemaOptions.call(this);
      if (opts.formats)
        addInitialFormats.call(this);
      this._addVocabularies();
      this._addDefaultMetaSchema();
      if (opts.keywords)
        addInitialKeywords.call(this, opts.keywords);
      if (typeof opts.meta == "object")
        this.addMetaSchema(opts.meta);
      addInitialSchemas.call(this);
      opts.validateFormats = formatOpt;
    }
    _addVocabularies() {
      this.addKeyword("$async");
    }
    _addDefaultMetaSchema() {
      const { $data, meta, schemaId } = this.opts;
      let _dataRefSchema = $dataRefSchema;
      if (schemaId === "id") {
        _dataRefSchema = { ...$dataRefSchema };
        _dataRefSchema.id = _dataRefSchema.$id;
        delete _dataRefSchema.$id;
      }
      if (meta && $data)
        this.addMetaSchema(_dataRefSchema, _dataRefSchema[schemaId], false);
    }
    defaultMeta() {
      const { meta, schemaId } = this.opts;
      return this.opts.defaultMeta = typeof meta == "object" ? meta[schemaId] || meta : undefined;
    }
    validate(schemaKeyRef, data) {
      let v;
      if (typeof schemaKeyRef == "string") {
        v = this.getSchema(schemaKeyRef);
        if (!v)
          throw new Error(`no schema with key or ref "${schemaKeyRef}"`);
      } else {
        v = this.compile(schemaKeyRef);
      }
      const valid = v(data);
      if (!("$async" in v))
        this.errors = v.errors;
      return valid;
    }
    compile(schema, _meta) {
      const sch = this._addSchema(schema, _meta);
      return sch.validate || this._compileSchemaEnv(sch);
    }
    compileAsync(schema, meta) {
      if (typeof this.opts.loadSchema != "function") {
        throw new Error("options.loadSchema should be a function");
      }
      const { loadSchema } = this.opts;
      return runCompileAsync.call(this, schema, meta);
      async function runCompileAsync(_schema, _meta) {
        await loadMetaSchema.call(this, _schema.$schema);
        const sch = this._addSchema(_schema, _meta);
        return sch.validate || _compileAsync.call(this, sch);
      }
      async function loadMetaSchema($ref) {
        if ($ref && !this.getSchema($ref)) {
          await runCompileAsync.call(this, { $ref }, true);
        }
      }
      async function _compileAsync(sch) {
        try {
          return this._compileSchemaEnv(sch);
        } catch (e) {
          if (!(e instanceof ref_error_1.default))
            throw e;
          checkLoaded.call(this, e);
          await loadMissingSchema.call(this, e.missingSchema);
          return _compileAsync.call(this, sch);
        }
      }
      function checkLoaded({ missingSchema: ref, missingRef }) {
        if (this.refs[ref]) {
          throw new Error(`AnySchema ${ref} is loaded but ${missingRef} cannot be resolved`);
        }
      }
      async function loadMissingSchema(ref) {
        const _schema = await _loadSchema.call(this, ref);
        if (!this.refs[ref])
          await loadMetaSchema.call(this, _schema.$schema);
        if (!this.refs[ref])
          this.addSchema(_schema, ref, meta);
      }
      async function _loadSchema(ref) {
        const p = this._loading[ref];
        if (p)
          return p;
        try {
          return await (this._loading[ref] = loadSchema(ref));
        } finally {
          delete this._loading[ref];
        }
      }
    }
    addSchema(schema, key, _meta, _validateSchema = this.opts.validateSchema) {
      if (Array.isArray(schema)) {
        for (const sch of schema)
          this.addSchema(sch, undefined, _meta, _validateSchema);
        return this;
      }
      let id;
      if (typeof schema === "object") {
        const { schemaId } = this.opts;
        id = schema[schemaId];
        if (id !== undefined && typeof id != "string") {
          throw new Error(`schema ${schemaId} must be string`);
        }
      }
      key = (0, resolve_1.normalizeId)(key || id);
      this._checkUnique(key);
      this.schemas[key] = this._addSchema(schema, _meta, key, _validateSchema, true);
      return this;
    }
    addMetaSchema(schema, key, _validateSchema = this.opts.validateSchema) {
      this.addSchema(schema, key, true, _validateSchema);
      return this;
    }
    validateSchema(schema, throwOrLogError) {
      if (typeof schema == "boolean")
        return true;
      let $schema;
      $schema = schema.$schema;
      if ($schema !== undefined && typeof $schema != "string") {
        throw new Error("$schema must be a string");
      }
      $schema = $schema || this.opts.defaultMeta || this.defaultMeta();
      if (!$schema) {
        this.logger.warn("meta-schema not available");
        this.errors = null;
        return true;
      }
      const valid = this.validate($schema, schema);
      if (!valid && throwOrLogError) {
        const message = "schema is invalid: " + this.errorsText();
        if (this.opts.validateSchema === "log")
          this.logger.error(message);
        else
          throw new Error(message);
      }
      return valid;
    }
    getSchema(keyRef) {
      let sch;
      while (typeof (sch = getSchEnv.call(this, keyRef)) == "string")
        keyRef = sch;
      if (sch === undefined) {
        const { schemaId } = this.opts;
        const root = new compile_1.SchemaEnv({ schema: {}, schemaId });
        sch = compile_1.resolveSchema.call(this, root, keyRef);
        if (!sch)
          return;
        this.refs[keyRef] = sch;
      }
      return sch.validate || this._compileSchemaEnv(sch);
    }
    removeSchema(schemaKeyRef) {
      if (schemaKeyRef instanceof RegExp) {
        this._removeAllSchemas(this.schemas, schemaKeyRef);
        this._removeAllSchemas(this.refs, schemaKeyRef);
        return this;
      }
      switch (typeof schemaKeyRef) {
        case "undefined":
          this._removeAllSchemas(this.schemas);
          this._removeAllSchemas(this.refs);
          this._cache.clear();
          return this;
        case "string": {
          const sch = getSchEnv.call(this, schemaKeyRef);
          if (typeof sch == "object")
            this._cache.delete(sch.schema);
          delete this.schemas[schemaKeyRef];
          delete this.refs[schemaKeyRef];
          return this;
        }
        case "object": {
          const cacheKey = schemaKeyRef;
          this._cache.delete(cacheKey);
          let id = schemaKeyRef[this.opts.schemaId];
          if (id) {
            id = (0, resolve_1.normalizeId)(id);
            delete this.schemas[id];
            delete this.refs[id];
          }
          return this;
        }
        default:
          throw new Error("ajv.removeSchema: invalid parameter");
      }
    }
    addVocabulary(definitions) {
      for (const def of definitions)
        this.addKeyword(def);
      return this;
    }
    addKeyword(kwdOrDef, def) {
      let keyword;
      if (typeof kwdOrDef == "string") {
        keyword = kwdOrDef;
        if (typeof def == "object") {
          this.logger.warn("these parameters are deprecated, see docs for addKeyword");
          def.keyword = keyword;
        }
      } else if (typeof kwdOrDef == "object" && def === undefined) {
        def = kwdOrDef;
        keyword = def.keyword;
        if (Array.isArray(keyword) && !keyword.length) {
          throw new Error("addKeywords: keyword must be string or non-empty array");
        }
      } else {
        throw new Error("invalid addKeywords parameters");
      }
      checkKeyword.call(this, keyword, def);
      if (!def) {
        (0, util_1.eachItem)(keyword, (kwd) => addRule.call(this, kwd));
        return this;
      }
      keywordMetaschema.call(this, def);
      const definition = {
        ...def,
        type: (0, dataType_1.getJSONTypes)(def.type),
        schemaType: (0, dataType_1.getJSONTypes)(def.schemaType)
      };
      (0, util_1.eachItem)(keyword, definition.type.length === 0 ? (k) => addRule.call(this, k, definition) : (k) => definition.type.forEach((t) => addRule.call(this, k, definition, t)));
      return this;
    }
    getKeyword(keyword) {
      const rule = this.RULES.all[keyword];
      return typeof rule == "object" ? rule.definition : !!rule;
    }
    removeKeyword(keyword) {
      const { RULES } = this;
      delete RULES.keywords[keyword];
      delete RULES.all[keyword];
      for (const group of RULES.rules) {
        const i = group.rules.findIndex((rule) => rule.keyword === keyword);
        if (i >= 0)
          group.rules.splice(i, 1);
      }
      return this;
    }
    addFormat(name, format) {
      if (typeof format == "string")
        format = new RegExp(format);
      this.formats[name] = format;
      return this;
    }
    errorsText(errors = this.errors, { separator = ", ", dataVar = "data" } = {}) {
      if (!errors || errors.length === 0)
        return "No errors";
      return errors.map((e) => `${dataVar}${e.instancePath} ${e.message}`).reduce((text, msg) => text + separator + msg);
    }
    $dataMetaSchema(metaSchema, keywordsJsonPointers) {
      const rules = this.RULES.all;
      metaSchema = JSON.parse(JSON.stringify(metaSchema));
      for (const jsonPointer of keywordsJsonPointers) {
        const segments = jsonPointer.split("/").slice(1);
        let keywords = metaSchema;
        for (const seg of segments)
          keywords = keywords[seg];
        for (const key in rules) {
          const rule = rules[key];
          if (typeof rule != "object")
            continue;
          const { $data } = rule.definition;
          const schema = keywords[key];
          if ($data && schema)
            keywords[key] = schemaOrData(schema);
        }
      }
      return metaSchema;
    }
    _removeAllSchemas(schemas, regex) {
      for (const keyRef in schemas) {
        const sch = schemas[keyRef];
        if (!regex || regex.test(keyRef)) {
          if (typeof sch == "string") {
            delete schemas[keyRef];
          } else if (sch && !sch.meta) {
            this._cache.delete(sch.schema);
            delete schemas[keyRef];
          }
        }
      }
    }
    _addSchema(schema, meta, baseId, validateSchema = this.opts.validateSchema, addSchema = this.opts.addUsedSchema) {
      let id;
      const { schemaId } = this.opts;
      if (typeof schema == "object") {
        id = schema[schemaId];
      } else {
        if (this.opts.jtd)
          throw new Error("schema must be object");
        else if (typeof schema != "boolean")
          throw new Error("schema must be object or boolean");
      }
      let sch = this._cache.get(schema);
      if (sch !== undefined)
        return sch;
      baseId = (0, resolve_1.normalizeId)(id || baseId);
      const localRefs = resolve_1.getSchemaRefs.call(this, schema, baseId);
      sch = new compile_1.SchemaEnv({ schema, schemaId, meta, baseId, localRefs });
      this._cache.set(sch.schema, sch);
      if (addSchema && !baseId.startsWith("#")) {
        if (baseId)
          this._checkUnique(baseId);
        this.refs[baseId] = sch;
      }
      if (validateSchema)
        this.validateSchema(schema, true);
      return sch;
    }
    _checkUnique(id) {
      if (this.schemas[id] || this.refs[id]) {
        throw new Error(`schema with key or id "${id}" already exists`);
      }
    }
    _compileSchemaEnv(sch) {
      if (sch.meta)
        this._compileMetaSchema(sch);
      else
        compile_1.compileSchema.call(this, sch);
      if (!sch.validate)
        throw new Error("ajv implementation error");
      return sch.validate;
    }
    _compileMetaSchema(sch) {
      const currentOpts = this.opts;
      this.opts = this._metaOpts;
      try {
        compile_1.compileSchema.call(this, sch);
      } finally {
        this.opts = currentOpts;
      }
    }
  }
  Ajv.ValidationError = validation_error_1.default;
  Ajv.MissingRefError = ref_error_1.default;
  exports.default = Ajv;
  function checkOptions(checkOpts, options, msg, log = "error") {
    for (const key in checkOpts) {
      const opt = key;
      if (opt in options)
        this.logger[log](`${msg}: option ${key}. ${checkOpts[opt]}`);
    }
  }
  function getSchEnv(keyRef) {
    keyRef = (0, resolve_1.normalizeId)(keyRef);
    return this.schemas[keyRef] || this.refs[keyRef];
  }
  function addInitialSchemas() {
    const optsSchemas = this.opts.schemas;
    if (!optsSchemas)
      return;
    if (Array.isArray(optsSchemas))
      this.addSchema(optsSchemas);
    else
      for (const key in optsSchemas)
        this.addSchema(optsSchemas[key], key);
  }
  function addInitialFormats() {
    for (const name in this.opts.formats) {
      const format = this.opts.formats[name];
      if (format)
        this.addFormat(name, format);
    }
  }
  function addInitialKeywords(defs) {
    if (Array.isArray(defs)) {
      this.addVocabulary(defs);
      return;
    }
    this.logger.warn("keywords option as map is deprecated, pass array");
    for (const keyword in defs) {
      const def = defs[keyword];
      if (!def.keyword)
        def.keyword = keyword;
      this.addKeyword(def);
    }
  }
  function getMetaSchemaOptions() {
    const metaOpts = { ...this.opts };
    for (const opt of META_IGNORE_OPTIONS)
      delete metaOpts[opt];
    return metaOpts;
  }
  var noLogs = { log() {}, warn() {}, error() {} };
  function getLogger(logger) {
    if (logger === false)
      return noLogs;
    if (logger === undefined)
      return console;
    if (logger.log && logger.warn && logger.error)
      return logger;
    throw new Error("logger must implement log, warn and error methods");
  }
  var KEYWORD_NAME = /^[a-z_$][a-z0-9_$:-]*$/i;
  function checkKeyword(keyword, def) {
    const { RULES } = this;
    (0, util_1.eachItem)(keyword, (kwd) => {
      if (RULES.keywords[kwd])
        throw new Error(`Keyword ${kwd} is already defined`);
      if (!KEYWORD_NAME.test(kwd))
        throw new Error(`Keyword ${kwd} has invalid name`);
    });
    if (!def)
      return;
    if (def.$data && !(("code" in def) || ("validate" in def))) {
      throw new Error('$data keyword must have "code" or "validate" function');
    }
  }
  function addRule(keyword, definition, dataType) {
    var _a;
    const post = definition === null || definition === undefined ? undefined : definition.post;
    if (dataType && post)
      throw new Error('keyword with "post" flag cannot have "type"');
    const { RULES } = this;
    let ruleGroup = post ? RULES.post : RULES.rules.find(({ type: t }) => t === dataType);
    if (!ruleGroup) {
      ruleGroup = { type: dataType, rules: [] };
      RULES.rules.push(ruleGroup);
    }
    RULES.keywords[keyword] = true;
    if (!definition)
      return;
    const rule = {
      keyword,
      definition: {
        ...definition,
        type: (0, dataType_1.getJSONTypes)(definition.type),
        schemaType: (0, dataType_1.getJSONTypes)(definition.schemaType)
      }
    };
    if (definition.before)
      addBeforeRule.call(this, ruleGroup, rule, definition.before);
    else
      ruleGroup.rules.push(rule);
    RULES.all[keyword] = rule;
    (_a = definition.implements) === null || _a === undefined || _a.forEach((kwd) => this.addKeyword(kwd));
  }
  function addBeforeRule(ruleGroup, rule, before) {
    const i = ruleGroup.rules.findIndex((_rule) => _rule.keyword === before);
    if (i >= 0) {
      ruleGroup.rules.splice(i, 0, rule);
    } else {
      ruleGroup.rules.push(rule);
      this.logger.warn(`rule ${before} is not defined`);
    }
  }
  function keywordMetaschema(def) {
    let { metaSchema } = def;
    if (metaSchema === undefined)
      return;
    if (def.$data && this.opts.$data)
      metaSchema = schemaOrData(metaSchema);
    def.validateSchema = this.compile(metaSchema, true);
  }
  var $dataRef = {
    $ref: "https://raw.githubusercontent.com/ajv-validator/ajv/master/lib/refs/data.json#"
  };
  function schemaOrData(schema) {
    return { anyOf: [schema, $dataRef] };
  }
});

// node_modules/ajv/dist/vocabularies/core/id.js
var require_id = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var def = {
    keyword: "id",
    code() {
      throw new Error('NOT SUPPORTED: keyword "id", use "$id" for schema ID');
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/core/ref.js
var require_ref = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.callRef = exports.getValidate = undefined;
  var ref_error_1 = require_ref_error();
  var code_1 = require_code2();
  var codegen_1 = require_codegen();
  var names_1 = require_names();
  var compile_1 = require_compile();
  var util_1 = require_util();
  var def = {
    keyword: "$ref",
    schemaType: "string",
    code(cxt) {
      const { gen, schema: $ref, it } = cxt;
      const { baseId, schemaEnv: env, validateName, opts, self } = it;
      const { root } = env;
      if (($ref === "#" || $ref === "#/") && baseId === root.baseId)
        return callRootRef();
      const schOrEnv = compile_1.resolveRef.call(self, root, baseId, $ref);
      if (schOrEnv === undefined)
        throw new ref_error_1.default(it.opts.uriResolver, baseId, $ref);
      if (schOrEnv instanceof compile_1.SchemaEnv)
        return callValidate(schOrEnv);
      return inlineRefSchema(schOrEnv);
      function callRootRef() {
        if (env === root)
          return callRef(cxt, validateName, env, env.$async);
        const rootName = gen.scopeValue("root", { ref: root });
        return callRef(cxt, (0, codegen_1._)`${rootName}.validate`, root, root.$async);
      }
      function callValidate(sch) {
        const v = getValidate(cxt, sch);
        callRef(cxt, v, sch, sch.$async);
      }
      function inlineRefSchema(sch) {
        const schName = gen.scopeValue("schema", opts.code.source === true ? { ref: sch, code: (0, codegen_1.stringify)(sch) } : { ref: sch });
        const valid = gen.name("valid");
        const schCxt = cxt.subschema({
          schema: sch,
          dataTypes: [],
          schemaPath: codegen_1.nil,
          topSchemaRef: schName,
          errSchemaPath: $ref
        }, valid);
        cxt.mergeEvaluated(schCxt);
        cxt.ok(valid);
      }
    }
  };
  function getValidate(cxt, sch) {
    const { gen } = cxt;
    return sch.validate ? gen.scopeValue("validate", { ref: sch.validate }) : (0, codegen_1._)`${gen.scopeValue("wrapper", { ref: sch })}.validate`;
  }
  exports.getValidate = getValidate;
  function callRef(cxt, v, sch, $async) {
    const { gen, it } = cxt;
    const { allErrors, schemaEnv: env, opts } = it;
    const passCxt = opts.passContext ? names_1.default.this : codegen_1.nil;
    if ($async)
      callAsyncRef();
    else
      callSyncRef();
    function callAsyncRef() {
      if (!env.$async)
        throw new Error("async schema referenced by sync schema");
      const valid = gen.let("valid");
      gen.try(() => {
        gen.code((0, codegen_1._)`await ${(0, code_1.callValidateCode)(cxt, v, passCxt)}`);
        addEvaluatedFrom(v);
        if (!allErrors)
          gen.assign(valid, true);
      }, (e) => {
        gen.if((0, codegen_1._)`!(${e} instanceof ${it.ValidationError})`, () => gen.throw(e));
        addErrorsFrom(e);
        if (!allErrors)
          gen.assign(valid, false);
      });
      cxt.ok(valid);
    }
    function callSyncRef() {
      cxt.result((0, code_1.callValidateCode)(cxt, v, passCxt), () => addEvaluatedFrom(v), () => addErrorsFrom(v));
    }
    function addErrorsFrom(source) {
      const errs = (0, codegen_1._)`${source}.errors`;
      gen.assign(names_1.default.vErrors, (0, codegen_1._)`${names_1.default.vErrors} === null ? ${errs} : ${names_1.default.vErrors}.concat(${errs})`);
      gen.assign(names_1.default.errors, (0, codegen_1._)`${names_1.default.vErrors}.length`);
    }
    function addEvaluatedFrom(source) {
      var _a;
      if (!it.opts.unevaluated)
        return;
      const schEvaluated = (_a = sch === null || sch === undefined ? undefined : sch.validate) === null || _a === undefined ? undefined : _a.evaluated;
      if (it.props !== true) {
        if (schEvaluated && !schEvaluated.dynamicProps) {
          if (schEvaluated.props !== undefined) {
            it.props = util_1.mergeEvaluated.props(gen, schEvaluated.props, it.props);
          }
        } else {
          const props = gen.var("props", (0, codegen_1._)`${source}.evaluated.props`);
          it.props = util_1.mergeEvaluated.props(gen, props, it.props, codegen_1.Name);
        }
      }
      if (it.items !== true) {
        if (schEvaluated && !schEvaluated.dynamicItems) {
          if (schEvaluated.items !== undefined) {
            it.items = util_1.mergeEvaluated.items(gen, schEvaluated.items, it.items);
          }
        } else {
          const items = gen.var("items", (0, codegen_1._)`${source}.evaluated.items`);
          it.items = util_1.mergeEvaluated.items(gen, items, it.items, codegen_1.Name);
        }
      }
    }
  }
  exports.callRef = callRef;
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/core/index.js
var require_core2 = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var id_1 = require_id();
  var ref_1 = require_ref();
  var core = [
    "$schema",
    "$id",
    "$defs",
    "$vocabulary",
    { keyword: "$comment" },
    "definitions",
    id_1.default,
    ref_1.default
  ];
  exports.default = core;
});

// node_modules/ajv/dist/vocabularies/validation/limitNumber.js
var require_limitNumber = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var ops = codegen_1.operators;
  var KWDs = {
    maximum: { okStr: "<=", ok: ops.LTE, fail: ops.GT },
    minimum: { okStr: ">=", ok: ops.GTE, fail: ops.LT },
    exclusiveMaximum: { okStr: "<", ok: ops.LT, fail: ops.GTE },
    exclusiveMinimum: { okStr: ">", ok: ops.GT, fail: ops.LTE }
  };
  var error = {
    message: ({ keyword, schemaCode }) => (0, codegen_1.str)`must be ${KWDs[keyword].okStr} ${schemaCode}`,
    params: ({ keyword, schemaCode }) => (0, codegen_1._)`{comparison: ${KWDs[keyword].okStr}, limit: ${schemaCode}}`
  };
  var def = {
    keyword: Object.keys(KWDs),
    type: "number",
    schemaType: "number",
    $data: true,
    error,
    code(cxt) {
      const { keyword, data, schemaCode } = cxt;
      cxt.fail$data((0, codegen_1._)`${data} ${KWDs[keyword].fail} ${schemaCode} || isNaN(${data})`);
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/multipleOf.js
var require_multipleOf = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var error = {
    message: ({ schemaCode }) => (0, codegen_1.str)`must be multiple of ${schemaCode}`,
    params: ({ schemaCode }) => (0, codegen_1._)`{multipleOf: ${schemaCode}}`
  };
  var def = {
    keyword: "multipleOf",
    type: "number",
    schemaType: "number",
    $data: true,
    error,
    code(cxt) {
      const { gen, data, schemaCode, it } = cxt;
      const prec = it.opts.multipleOfPrecision;
      const res = gen.let("res");
      const invalid = prec ? (0, codegen_1._)`Math.abs(Math.round(${res}) - ${res}) > 1e-${prec}` : (0, codegen_1._)`${res} !== parseInt(${res})`;
      cxt.fail$data((0, codegen_1._)`(${schemaCode} === 0 || (${res} = ${data}/${schemaCode}, ${invalid}))`);
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/runtime/ucs2length.js
var require_ucs2length = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  function ucs2length(str) {
    const len = str.length;
    let length = 0;
    let pos = 0;
    let value;
    while (pos < len) {
      length++;
      value = str.charCodeAt(pos++);
      if (value >= 55296 && value <= 56319 && pos < len) {
        value = str.charCodeAt(pos);
        if ((value & 64512) === 56320)
          pos++;
      }
    }
    return length;
  }
  exports.default = ucs2length;
  ucs2length.code = 'require("ajv/dist/runtime/ucs2length").default';
});

// node_modules/ajv/dist/vocabularies/validation/limitLength.js
var require_limitLength = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var ucs2length_1 = require_ucs2length();
  var error = {
    message({ keyword, schemaCode }) {
      const comp = keyword === "maxLength" ? "more" : "fewer";
      return (0, codegen_1.str)`must NOT have ${comp} than ${schemaCode} characters`;
    },
    params: ({ schemaCode }) => (0, codegen_1._)`{limit: ${schemaCode}}`
  };
  var def = {
    keyword: ["maxLength", "minLength"],
    type: "string",
    schemaType: "number",
    $data: true,
    error,
    code(cxt) {
      const { keyword, data, schemaCode, it } = cxt;
      const op = keyword === "maxLength" ? codegen_1.operators.GT : codegen_1.operators.LT;
      const len = it.opts.unicode === false ? (0, codegen_1._)`${data}.length` : (0, codegen_1._)`${(0, util_1.useFunc)(cxt.gen, ucs2length_1.default)}(${data})`;
      cxt.fail$data((0, codegen_1._)`${len} ${op} ${schemaCode}`);
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/pattern.js
var require_pattern = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var code_1 = require_code2();
  var util_1 = require_util();
  var codegen_1 = require_codegen();
  var error = {
    message: ({ schemaCode }) => (0, codegen_1.str)`must match pattern "${schemaCode}"`,
    params: ({ schemaCode }) => (0, codegen_1._)`{pattern: ${schemaCode}}`
  };
  var def = {
    keyword: "pattern",
    type: "string",
    schemaType: "string",
    $data: true,
    error,
    code(cxt) {
      const { gen, data, $data, schema, schemaCode, it } = cxt;
      const u = it.opts.unicodeRegExp ? "u" : "";
      if ($data) {
        const { regExp } = it.opts.code;
        const regExpCode = regExp.code === "new RegExp" ? (0, codegen_1._)`new RegExp` : (0, util_1.useFunc)(gen, regExp);
        const valid = gen.let("valid");
        gen.try(() => gen.assign(valid, (0, codegen_1._)`${regExpCode}(${schemaCode}, ${u}).test(${data})`), () => gen.assign(valid, false));
        cxt.fail$data((0, codegen_1._)`!${valid}`);
      } else {
        const regExp = (0, code_1.usePattern)(cxt, schema);
        cxt.fail$data((0, codegen_1._)`!${regExp}.test(${data})`);
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/limitProperties.js
var require_limitProperties = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var error = {
    message({ keyword, schemaCode }) {
      const comp = keyword === "maxProperties" ? "more" : "fewer";
      return (0, codegen_1.str)`must NOT have ${comp} than ${schemaCode} properties`;
    },
    params: ({ schemaCode }) => (0, codegen_1._)`{limit: ${schemaCode}}`
  };
  var def = {
    keyword: ["maxProperties", "minProperties"],
    type: "object",
    schemaType: "number",
    $data: true,
    error,
    code(cxt) {
      const { keyword, data, schemaCode } = cxt;
      const op = keyword === "maxProperties" ? codegen_1.operators.GT : codegen_1.operators.LT;
      cxt.fail$data((0, codegen_1._)`Object.keys(${data}).length ${op} ${schemaCode}`);
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/required.js
var require_required = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var code_1 = require_code2();
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var error = {
    message: ({ params: { missingProperty } }) => (0, codegen_1.str)`must have required property '${missingProperty}'`,
    params: ({ params: { missingProperty } }) => (0, codegen_1._)`{missingProperty: ${missingProperty}}`
  };
  var def = {
    keyword: "required",
    type: "object",
    schemaType: "array",
    $data: true,
    error,
    code(cxt) {
      const { gen, schema, schemaCode, data, $data, it } = cxt;
      const { opts } = it;
      if (!$data && schema.length === 0)
        return;
      const useLoop = schema.length >= opts.loopRequired;
      if (it.allErrors)
        allErrorsMode();
      else
        exitOnErrorMode();
      if (opts.strictRequired) {
        const props = cxt.parentSchema.properties;
        const { definedProperties } = cxt.it;
        for (const requiredKey of schema) {
          if ((props === null || props === undefined ? undefined : props[requiredKey]) === undefined && !definedProperties.has(requiredKey)) {
            const schemaPath = it.schemaEnv.baseId + it.errSchemaPath;
            const msg = `required property "${requiredKey}" is not defined at "${schemaPath}" (strictRequired)`;
            (0, util_1.checkStrictMode)(it, msg, it.opts.strictRequired);
          }
        }
      }
      function allErrorsMode() {
        if (useLoop || $data) {
          cxt.block$data(codegen_1.nil, loopAllRequired);
        } else {
          for (const prop of schema) {
            (0, code_1.checkReportMissingProp)(cxt, prop);
          }
        }
      }
      function exitOnErrorMode() {
        const missing = gen.let("missing");
        if (useLoop || $data) {
          const valid = gen.let("valid", true);
          cxt.block$data(valid, () => loopUntilMissing(missing, valid));
          cxt.ok(valid);
        } else {
          gen.if((0, code_1.checkMissingProp)(cxt, schema, missing));
          (0, code_1.reportMissingProp)(cxt, missing);
          gen.else();
        }
      }
      function loopAllRequired() {
        gen.forOf("prop", schemaCode, (prop) => {
          cxt.setParams({ missingProperty: prop });
          gen.if((0, code_1.noPropertyInData)(gen, data, prop, opts.ownProperties), () => cxt.error());
        });
      }
      function loopUntilMissing(missing, valid) {
        cxt.setParams({ missingProperty: missing });
        gen.forOf(missing, schemaCode, () => {
          gen.assign(valid, (0, code_1.propertyInData)(gen, data, missing, opts.ownProperties));
          gen.if((0, codegen_1.not)(valid), () => {
            cxt.error();
            gen.break();
          });
        }, codegen_1.nil);
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/limitItems.js
var require_limitItems = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var error = {
    message({ keyword, schemaCode }) {
      const comp = keyword === "maxItems" ? "more" : "fewer";
      return (0, codegen_1.str)`must NOT have ${comp} than ${schemaCode} items`;
    },
    params: ({ schemaCode }) => (0, codegen_1._)`{limit: ${schemaCode}}`
  };
  var def = {
    keyword: ["maxItems", "minItems"],
    type: "array",
    schemaType: "number",
    $data: true,
    error,
    code(cxt) {
      const { keyword, data, schemaCode } = cxt;
      const op = keyword === "maxItems" ? codegen_1.operators.GT : codegen_1.operators.LT;
      cxt.fail$data((0, codegen_1._)`${data}.length ${op} ${schemaCode}`);
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/runtime/equal.js
var require_equal = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var equal = require_fast_deep_equal();
  equal.code = 'require("ajv/dist/runtime/equal").default';
  exports.default = equal;
});

// node_modules/ajv/dist/vocabularies/validation/uniqueItems.js
var require_uniqueItems = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var dataType_1 = require_dataType();
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var equal_1 = require_equal();
  var error = {
    message: ({ params: { i, j } }) => (0, codegen_1.str)`must NOT have duplicate items (items ## ${j} and ${i} are identical)`,
    params: ({ params: { i, j } }) => (0, codegen_1._)`{i: ${i}, j: ${j}}`
  };
  var def = {
    keyword: "uniqueItems",
    type: "array",
    schemaType: "boolean",
    $data: true,
    error,
    code(cxt) {
      const { gen, data, $data, schema, parentSchema, schemaCode, it } = cxt;
      if (!$data && !schema)
        return;
      const valid = gen.let("valid");
      const itemTypes = parentSchema.items ? (0, dataType_1.getSchemaTypes)(parentSchema.items) : [];
      cxt.block$data(valid, validateUniqueItems, (0, codegen_1._)`${schemaCode} === false`);
      cxt.ok(valid);
      function validateUniqueItems() {
        const i = gen.let("i", (0, codegen_1._)`${data}.length`);
        const j = gen.let("j");
        cxt.setParams({ i, j });
        gen.assign(valid, true);
        gen.if((0, codegen_1._)`${i} > 1`, () => (canOptimize() ? loopN : loopN2)(i, j));
      }
      function canOptimize() {
        return itemTypes.length > 0 && !itemTypes.some((t) => t === "object" || t === "array");
      }
      function loopN(i, j) {
        const item = gen.name("item");
        const wrongType = (0, dataType_1.checkDataTypes)(itemTypes, item, it.opts.strictNumbers, dataType_1.DataType.Wrong);
        const indices = gen.const("indices", (0, codegen_1._)`{}`);
        gen.for((0, codegen_1._)`;${i}--;`, () => {
          gen.let(item, (0, codegen_1._)`${data}[${i}]`);
          gen.if(wrongType, (0, codegen_1._)`continue`);
          if (itemTypes.length > 1)
            gen.if((0, codegen_1._)`typeof ${item} == "string"`, (0, codegen_1._)`${item} += "_"`);
          gen.if((0, codegen_1._)`typeof ${indices}[${item}] == "number"`, () => {
            gen.assign(j, (0, codegen_1._)`${indices}[${item}]`);
            cxt.error();
            gen.assign(valid, false).break();
          }).code((0, codegen_1._)`${indices}[${item}] = ${i}`);
        });
      }
      function loopN2(i, j) {
        const eql = (0, util_1.useFunc)(gen, equal_1.default);
        const outer = gen.name("outer");
        gen.label(outer).for((0, codegen_1._)`;${i}--;`, () => gen.for((0, codegen_1._)`${j} = ${i}; ${j}--;`, () => gen.if((0, codegen_1._)`${eql}(${data}[${i}], ${data}[${j}])`, () => {
          cxt.error();
          gen.assign(valid, false).break(outer);
        })));
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/const.js
var require_const = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var equal_1 = require_equal();
  var error = {
    message: "must be equal to constant",
    params: ({ schemaCode }) => (0, codegen_1._)`{allowedValue: ${schemaCode}}`
  };
  var def = {
    keyword: "const",
    $data: true,
    error,
    code(cxt) {
      const { gen, data, $data, schemaCode, schema } = cxt;
      if ($data || schema && typeof schema == "object") {
        cxt.fail$data((0, codegen_1._)`!${(0, util_1.useFunc)(gen, equal_1.default)}(${data}, ${schemaCode})`);
      } else {
        cxt.fail((0, codegen_1._)`${schema} !== ${data}`);
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/enum.js
var require_enum = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var equal_1 = require_equal();
  var error = {
    message: "must be equal to one of the allowed values",
    params: ({ schemaCode }) => (0, codegen_1._)`{allowedValues: ${schemaCode}}`
  };
  var def = {
    keyword: "enum",
    schemaType: "array",
    $data: true,
    error,
    code(cxt) {
      const { gen, data, $data, schema, schemaCode, it } = cxt;
      if (!$data && schema.length === 0)
        throw new Error("enum must have non-empty array");
      const useLoop = schema.length >= it.opts.loopEnum;
      let eql;
      const getEql = () => eql !== null && eql !== undefined ? eql : eql = (0, util_1.useFunc)(gen, equal_1.default);
      let valid;
      if (useLoop || $data) {
        valid = gen.let("valid");
        cxt.block$data(valid, loopEnum);
      } else {
        if (!Array.isArray(schema))
          throw new Error("ajv implementation error");
        const vSchema = gen.const("vSchema", schemaCode);
        valid = (0, codegen_1.or)(...schema.map((_x, i) => equalCode(vSchema, i)));
      }
      cxt.pass(valid);
      function loopEnum() {
        gen.assign(valid, false);
        gen.forOf("v", schemaCode, (v) => gen.if((0, codegen_1._)`${getEql()}(${data}, ${v})`, () => gen.assign(valid, true).break()));
      }
      function equalCode(vSchema, i) {
        const sch = schema[i];
        return typeof sch === "object" && sch !== null ? (0, codegen_1._)`${getEql()}(${data}, ${vSchema}[${i}])` : (0, codegen_1._)`${data} === ${sch}`;
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/index.js
var require_validation = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var limitNumber_1 = require_limitNumber();
  var multipleOf_1 = require_multipleOf();
  var limitLength_1 = require_limitLength();
  var pattern_1 = require_pattern();
  var limitProperties_1 = require_limitProperties();
  var required_1 = require_required();
  var limitItems_1 = require_limitItems();
  var uniqueItems_1 = require_uniqueItems();
  var const_1 = require_const();
  var enum_1 = require_enum();
  var validation = [
    limitNumber_1.default,
    multipleOf_1.default,
    limitLength_1.default,
    pattern_1.default,
    limitProperties_1.default,
    required_1.default,
    limitItems_1.default,
    uniqueItems_1.default,
    { keyword: "type", schemaType: ["string", "array"] },
    { keyword: "nullable", schemaType: "boolean" },
    const_1.default,
    enum_1.default
  ];
  exports.default = validation;
});

// node_modules/ajv/dist/vocabularies/applicator/additionalItems.js
var require_additionalItems = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.validateAdditionalItems = undefined;
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var error = {
    message: ({ params: { len } }) => (0, codegen_1.str)`must NOT have more than ${len} items`,
    params: ({ params: { len } }) => (0, codegen_1._)`{limit: ${len}}`
  };
  var def = {
    keyword: "additionalItems",
    type: "array",
    schemaType: ["boolean", "object"],
    before: "uniqueItems",
    error,
    code(cxt) {
      const { parentSchema, it } = cxt;
      const { items } = parentSchema;
      if (!Array.isArray(items)) {
        (0, util_1.checkStrictMode)(it, '"additionalItems" is ignored when "items" is not an array of schemas');
        return;
      }
      validateAdditionalItems(cxt, items);
    }
  };
  function validateAdditionalItems(cxt, items) {
    const { gen, schema, data, keyword, it } = cxt;
    it.items = true;
    const len = gen.const("len", (0, codegen_1._)`${data}.length`);
    if (schema === false) {
      cxt.setParams({ len: items.length });
      cxt.pass((0, codegen_1._)`${len} <= ${items.length}`);
    } else if (typeof schema == "object" && !(0, util_1.alwaysValidSchema)(it, schema)) {
      const valid = gen.var("valid", (0, codegen_1._)`${len} <= ${items.length}`);
      gen.if((0, codegen_1.not)(valid), () => validateItems(valid));
      cxt.ok(valid);
    }
    function validateItems(valid) {
      gen.forRange("i", items.length, len, (i) => {
        cxt.subschema({ keyword, dataProp: i, dataPropType: util_1.Type.Num }, valid);
        if (!it.allErrors)
          gen.if((0, codegen_1.not)(valid), () => gen.break());
      });
    }
  }
  exports.validateAdditionalItems = validateAdditionalItems;
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/items.js
var require_items = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.validateTuple = undefined;
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var code_1 = require_code2();
  var def = {
    keyword: "items",
    type: "array",
    schemaType: ["object", "array", "boolean"],
    before: "uniqueItems",
    code(cxt) {
      const { schema, it } = cxt;
      if (Array.isArray(schema))
        return validateTuple(cxt, "additionalItems", schema);
      it.items = true;
      if ((0, util_1.alwaysValidSchema)(it, schema))
        return;
      cxt.ok((0, code_1.validateArray)(cxt));
    }
  };
  function validateTuple(cxt, extraItems, schArr = cxt.schema) {
    const { gen, parentSchema, data, keyword, it } = cxt;
    checkStrictTuple(parentSchema);
    if (it.opts.unevaluated && schArr.length && it.items !== true) {
      it.items = util_1.mergeEvaluated.items(gen, schArr.length, it.items);
    }
    const valid = gen.name("valid");
    const len = gen.const("len", (0, codegen_1._)`${data}.length`);
    schArr.forEach((sch, i) => {
      if ((0, util_1.alwaysValidSchema)(it, sch))
        return;
      gen.if((0, codegen_1._)`${len} > ${i}`, () => cxt.subschema({
        keyword,
        schemaProp: i,
        dataProp: i
      }, valid));
      cxt.ok(valid);
    });
    function checkStrictTuple(sch) {
      const { opts, errSchemaPath } = it;
      const l = schArr.length;
      const fullTuple = l === sch.minItems && (l === sch.maxItems || sch[extraItems] === false);
      if (opts.strictTuples && !fullTuple) {
        const msg = `"${keyword}" is ${l}-tuple, but minItems or maxItems/${extraItems} are not specified or different at path "${errSchemaPath}"`;
        (0, util_1.checkStrictMode)(it, msg, opts.strictTuples);
      }
    }
  }
  exports.validateTuple = validateTuple;
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/prefixItems.js
var require_prefixItems = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var items_1 = require_items();
  var def = {
    keyword: "prefixItems",
    type: "array",
    schemaType: ["array"],
    before: "uniqueItems",
    code: (cxt) => (0, items_1.validateTuple)(cxt, "items")
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/items2020.js
var require_items2020 = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var code_1 = require_code2();
  var additionalItems_1 = require_additionalItems();
  var error = {
    message: ({ params: { len } }) => (0, codegen_1.str)`must NOT have more than ${len} items`,
    params: ({ params: { len } }) => (0, codegen_1._)`{limit: ${len}}`
  };
  var def = {
    keyword: "items",
    type: "array",
    schemaType: ["object", "boolean"],
    before: "uniqueItems",
    error,
    code(cxt) {
      const { schema, parentSchema, it } = cxt;
      const { prefixItems } = parentSchema;
      it.items = true;
      if ((0, util_1.alwaysValidSchema)(it, schema))
        return;
      if (prefixItems)
        (0, additionalItems_1.validateAdditionalItems)(cxt, prefixItems);
      else
        cxt.ok((0, code_1.validateArray)(cxt));
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/contains.js
var require_contains = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var error = {
    message: ({ params: { min, max } }) => max === undefined ? (0, codegen_1.str)`must contain at least ${min} valid item(s)` : (0, codegen_1.str)`must contain at least ${min} and no more than ${max} valid item(s)`,
    params: ({ params: { min, max } }) => max === undefined ? (0, codegen_1._)`{minContains: ${min}}` : (0, codegen_1._)`{minContains: ${min}, maxContains: ${max}}`
  };
  var def = {
    keyword: "contains",
    type: "array",
    schemaType: ["object", "boolean"],
    before: "uniqueItems",
    trackErrors: true,
    error,
    code(cxt) {
      const { gen, schema, parentSchema, data, it } = cxt;
      let min;
      let max;
      const { minContains, maxContains } = parentSchema;
      if (it.opts.next) {
        min = minContains === undefined ? 1 : minContains;
        max = maxContains;
      } else {
        min = 1;
      }
      const len = gen.const("len", (0, codegen_1._)`${data}.length`);
      cxt.setParams({ min, max });
      if (max === undefined && min === 0) {
        (0, util_1.checkStrictMode)(it, `"minContains" == 0 without "maxContains": "contains" keyword ignored`);
        return;
      }
      if (max !== undefined && min > max) {
        (0, util_1.checkStrictMode)(it, `"minContains" > "maxContains" is always invalid`);
        cxt.fail();
        return;
      }
      if ((0, util_1.alwaysValidSchema)(it, schema)) {
        let cond = (0, codegen_1._)`${len} >= ${min}`;
        if (max !== undefined)
          cond = (0, codegen_1._)`${cond} && ${len} <= ${max}`;
        cxt.pass(cond);
        return;
      }
      it.items = true;
      const valid = gen.name("valid");
      if (max === undefined && min === 1) {
        validateItems(valid, () => gen.if(valid, () => gen.break()));
      } else if (min === 0) {
        gen.let(valid, true);
        if (max !== undefined)
          gen.if((0, codegen_1._)`${data}.length > 0`, validateItemsWithCount);
      } else {
        gen.let(valid, false);
        validateItemsWithCount();
      }
      cxt.result(valid, () => cxt.reset());
      function validateItemsWithCount() {
        const schValid = gen.name("_valid");
        const count = gen.let("count", 0);
        validateItems(schValid, () => gen.if(schValid, () => checkLimits(count)));
      }
      function validateItems(_valid, block) {
        gen.forRange("i", 0, len, (i) => {
          cxt.subschema({
            keyword: "contains",
            dataProp: i,
            dataPropType: util_1.Type.Num,
            compositeRule: true
          }, _valid);
          block();
        });
      }
      function checkLimits(count) {
        gen.code((0, codegen_1._)`${count}++`);
        if (max === undefined) {
          gen.if((0, codegen_1._)`${count} >= ${min}`, () => gen.assign(valid, true).break());
        } else {
          gen.if((0, codegen_1._)`${count} > ${max}`, () => gen.assign(valid, false).break());
          if (min === 1)
            gen.assign(valid, true);
          else
            gen.if((0, codegen_1._)`${count} >= ${min}`, () => gen.assign(valid, true));
        }
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/dependencies.js
var require_dependencies = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.validateSchemaDeps = exports.validatePropertyDeps = exports.error = undefined;
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var code_1 = require_code2();
  exports.error = {
    message: ({ params: { property, depsCount, deps } }) => {
      const property_ies = depsCount === 1 ? "property" : "properties";
      return (0, codegen_1.str)`must have ${property_ies} ${deps} when property ${property} is present`;
    },
    params: ({ params: { property, depsCount, deps, missingProperty } }) => (0, codegen_1._)`{property: ${property},
    missingProperty: ${missingProperty},
    depsCount: ${depsCount},
    deps: ${deps}}`
  };
  var def = {
    keyword: "dependencies",
    type: "object",
    schemaType: "object",
    error: exports.error,
    code(cxt) {
      const [propDeps, schDeps] = splitDependencies(cxt);
      validatePropertyDeps(cxt, propDeps);
      validateSchemaDeps(cxt, schDeps);
    }
  };
  function splitDependencies({ schema }) {
    const propertyDeps = {};
    const schemaDeps = {};
    for (const key in schema) {
      if (key === "__proto__")
        continue;
      const deps = Array.isArray(schema[key]) ? propertyDeps : schemaDeps;
      deps[key] = schema[key];
    }
    return [propertyDeps, schemaDeps];
  }
  function validatePropertyDeps(cxt, propertyDeps = cxt.schema) {
    const { gen, data, it } = cxt;
    if (Object.keys(propertyDeps).length === 0)
      return;
    const missing = gen.let("missing");
    for (const prop in propertyDeps) {
      const deps = propertyDeps[prop];
      if (deps.length === 0)
        continue;
      const hasProperty = (0, code_1.propertyInData)(gen, data, prop, it.opts.ownProperties);
      cxt.setParams({
        property: prop,
        depsCount: deps.length,
        deps: deps.join(", ")
      });
      if (it.allErrors) {
        gen.if(hasProperty, () => {
          for (const depProp of deps) {
            (0, code_1.checkReportMissingProp)(cxt, depProp);
          }
        });
      } else {
        gen.if((0, codegen_1._)`${hasProperty} && (${(0, code_1.checkMissingProp)(cxt, deps, missing)})`);
        (0, code_1.reportMissingProp)(cxt, missing);
        gen.else();
      }
    }
  }
  exports.validatePropertyDeps = validatePropertyDeps;
  function validateSchemaDeps(cxt, schemaDeps = cxt.schema) {
    const { gen, data, keyword, it } = cxt;
    const valid = gen.name("valid");
    for (const prop in schemaDeps) {
      if ((0, util_1.alwaysValidSchema)(it, schemaDeps[prop]))
        continue;
      gen.if((0, code_1.propertyInData)(gen, data, prop, it.opts.ownProperties), () => {
        const schCxt = cxt.subschema({ keyword, schemaProp: prop }, valid);
        cxt.mergeValidEvaluated(schCxt, valid);
      }, () => gen.var(valid, true));
      cxt.ok(valid);
    }
  }
  exports.validateSchemaDeps = validateSchemaDeps;
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/propertyNames.js
var require_propertyNames = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var error = {
    message: "property name must be valid",
    params: ({ params }) => (0, codegen_1._)`{propertyName: ${params.propertyName}}`
  };
  var def = {
    keyword: "propertyNames",
    type: "object",
    schemaType: ["object", "boolean"],
    error,
    code(cxt) {
      const { gen, schema, data, it } = cxt;
      if ((0, util_1.alwaysValidSchema)(it, schema))
        return;
      const valid = gen.name("valid");
      gen.forIn("key", data, (key) => {
        cxt.setParams({ propertyName: key });
        cxt.subschema({
          keyword: "propertyNames",
          data: key,
          dataTypes: ["string"],
          propertyName: key,
          compositeRule: true
        }, valid);
        gen.if((0, codegen_1.not)(valid), () => {
          cxt.error(true);
          if (!it.allErrors)
            gen.break();
        });
      });
      cxt.ok(valid);
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/additionalProperties.js
var require_additionalProperties = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var code_1 = require_code2();
  var codegen_1 = require_codegen();
  var names_1 = require_names();
  var util_1 = require_util();
  var error = {
    message: "must NOT have additional properties",
    params: ({ params }) => (0, codegen_1._)`{additionalProperty: ${params.additionalProperty}}`
  };
  var def = {
    keyword: "additionalProperties",
    type: ["object"],
    schemaType: ["boolean", "object"],
    allowUndefined: true,
    trackErrors: true,
    error,
    code(cxt) {
      const { gen, schema, parentSchema, data, errsCount, it } = cxt;
      if (!errsCount)
        throw new Error("ajv implementation error");
      const { allErrors, opts } = it;
      it.props = true;
      if (opts.removeAdditional !== "all" && (0, util_1.alwaysValidSchema)(it, schema))
        return;
      const props = (0, code_1.allSchemaProperties)(parentSchema.properties);
      const patProps = (0, code_1.allSchemaProperties)(parentSchema.patternProperties);
      checkAdditionalProperties();
      cxt.ok((0, codegen_1._)`${errsCount} === ${names_1.default.errors}`);
      function checkAdditionalProperties() {
        gen.forIn("key", data, (key) => {
          if (!props.length && !patProps.length)
            additionalPropertyCode(key);
          else
            gen.if(isAdditional(key), () => additionalPropertyCode(key));
        });
      }
      function isAdditional(key) {
        let definedProp;
        if (props.length > 8) {
          const propsSchema = (0, util_1.schemaRefOrVal)(it, parentSchema.properties, "properties");
          definedProp = (0, code_1.isOwnProperty)(gen, propsSchema, key);
        } else if (props.length) {
          definedProp = (0, codegen_1.or)(...props.map((p) => (0, codegen_1._)`${key} === ${p}`));
        } else {
          definedProp = codegen_1.nil;
        }
        if (patProps.length) {
          definedProp = (0, codegen_1.or)(definedProp, ...patProps.map((p) => (0, codegen_1._)`${(0, code_1.usePattern)(cxt, p)}.test(${key})`));
        }
        return (0, codegen_1.not)(definedProp);
      }
      function deleteAdditional(key) {
        gen.code((0, codegen_1._)`delete ${data}[${key}]`);
      }
      function additionalPropertyCode(key) {
        if (opts.removeAdditional === "all" || opts.removeAdditional && schema === false) {
          deleteAdditional(key);
          return;
        }
        if (schema === false) {
          cxt.setParams({ additionalProperty: key });
          cxt.error();
          if (!allErrors)
            gen.break();
          return;
        }
        if (typeof schema == "object" && !(0, util_1.alwaysValidSchema)(it, schema)) {
          const valid = gen.name("valid");
          if (opts.removeAdditional === "failing") {
            applyAdditionalSchema(key, valid, false);
            gen.if((0, codegen_1.not)(valid), () => {
              cxt.reset();
              deleteAdditional(key);
            });
          } else {
            applyAdditionalSchema(key, valid);
            if (!allErrors)
              gen.if((0, codegen_1.not)(valid), () => gen.break());
          }
        }
      }
      function applyAdditionalSchema(key, valid, errors) {
        const subschema = {
          keyword: "additionalProperties",
          dataProp: key,
          dataPropType: util_1.Type.Str
        };
        if (errors === false) {
          Object.assign(subschema, {
            compositeRule: true,
            createErrors: false,
            allErrors: false
          });
        }
        cxt.subschema(subschema, valid);
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/properties.js
var require_properties = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var validate_1 = require_validate();
  var code_1 = require_code2();
  var util_1 = require_util();
  var additionalProperties_1 = require_additionalProperties();
  var def = {
    keyword: "properties",
    type: "object",
    schemaType: "object",
    code(cxt) {
      const { gen, schema, parentSchema, data, it } = cxt;
      if (it.opts.removeAdditional === "all" && parentSchema.additionalProperties === undefined) {
        additionalProperties_1.default.code(new validate_1.KeywordCxt(it, additionalProperties_1.default, "additionalProperties"));
      }
      const allProps = (0, code_1.allSchemaProperties)(schema);
      for (const prop of allProps) {
        it.definedProperties.add(prop);
      }
      if (it.opts.unevaluated && allProps.length && it.props !== true) {
        it.props = util_1.mergeEvaluated.props(gen, (0, util_1.toHash)(allProps), it.props);
      }
      const properties = allProps.filter((p) => !(0, util_1.alwaysValidSchema)(it, schema[p]));
      if (properties.length === 0)
        return;
      const valid = gen.name("valid");
      for (const prop of properties) {
        if (hasDefault(prop)) {
          applyPropertySchema(prop);
        } else {
          gen.if((0, code_1.propertyInData)(gen, data, prop, it.opts.ownProperties));
          applyPropertySchema(prop);
          if (!it.allErrors)
            gen.else().var(valid, true);
          gen.endIf();
        }
        cxt.it.definedProperties.add(prop);
        cxt.ok(valid);
      }
      function hasDefault(prop) {
        return it.opts.useDefaults && !it.compositeRule && schema[prop].default !== undefined;
      }
      function applyPropertySchema(prop) {
        cxt.subschema({
          keyword: "properties",
          schemaProp: prop,
          dataProp: prop
        }, valid);
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/patternProperties.js
var require_patternProperties = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var code_1 = require_code2();
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var util_2 = require_util();
  var def = {
    keyword: "patternProperties",
    type: "object",
    schemaType: "object",
    code(cxt) {
      const { gen, schema, data, parentSchema, it } = cxt;
      const { opts } = it;
      const patterns = (0, code_1.allSchemaProperties)(schema);
      const alwaysValidPatterns = patterns.filter((p) => (0, util_1.alwaysValidSchema)(it, schema[p]));
      if (patterns.length === 0 || alwaysValidPatterns.length === patterns.length && (!it.opts.unevaluated || it.props === true)) {
        return;
      }
      const checkProperties = opts.strictSchema && !opts.allowMatchingProperties && parentSchema.properties;
      const valid = gen.name("valid");
      if (it.props !== true && !(it.props instanceof codegen_1.Name)) {
        it.props = (0, util_2.evaluatedPropsToName)(gen, it.props);
      }
      const { props } = it;
      validatePatternProperties();
      function validatePatternProperties() {
        for (const pat of patterns) {
          if (checkProperties)
            checkMatchingProperties(pat);
          if (it.allErrors) {
            validateProperties(pat);
          } else {
            gen.var(valid, true);
            validateProperties(pat);
            gen.if(valid);
          }
        }
      }
      function checkMatchingProperties(pat) {
        for (const prop in checkProperties) {
          if (new RegExp(pat).test(prop)) {
            (0, util_1.checkStrictMode)(it, `property ${prop} matches pattern ${pat} (use allowMatchingProperties)`);
          }
        }
      }
      function validateProperties(pat) {
        gen.forIn("key", data, (key) => {
          gen.if((0, codegen_1._)`${(0, code_1.usePattern)(cxt, pat)}.test(${key})`, () => {
            const alwaysValid = alwaysValidPatterns.includes(pat);
            if (!alwaysValid) {
              cxt.subschema({
                keyword: "patternProperties",
                schemaProp: pat,
                dataProp: key,
                dataPropType: util_2.Type.Str
              }, valid);
            }
            if (it.opts.unevaluated && props !== true) {
              gen.assign((0, codegen_1._)`${props}[${key}]`, true);
            } else if (!alwaysValid && !it.allErrors) {
              gen.if((0, codegen_1.not)(valid), () => gen.break());
            }
          });
        });
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/not.js
var require_not = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var util_1 = require_util();
  var def = {
    keyword: "not",
    schemaType: ["object", "boolean"],
    trackErrors: true,
    code(cxt) {
      const { gen, schema, it } = cxt;
      if ((0, util_1.alwaysValidSchema)(it, schema)) {
        cxt.fail();
        return;
      }
      const valid = gen.name("valid");
      cxt.subschema({
        keyword: "not",
        compositeRule: true,
        createErrors: false,
        allErrors: false
      }, valid);
      cxt.failResult(valid, () => cxt.reset(), () => cxt.error());
    },
    error: { message: "must NOT be valid" }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/anyOf.js
var require_anyOf = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var code_1 = require_code2();
  var def = {
    keyword: "anyOf",
    schemaType: "array",
    trackErrors: true,
    code: code_1.validateUnion,
    error: { message: "must match a schema in anyOf" }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/oneOf.js
var require_oneOf = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var error = {
    message: "must match exactly one schema in oneOf",
    params: ({ params }) => (0, codegen_1._)`{passingSchemas: ${params.passing}}`
  };
  var def = {
    keyword: "oneOf",
    schemaType: "array",
    trackErrors: true,
    error,
    code(cxt) {
      const { gen, schema, parentSchema, it } = cxt;
      if (!Array.isArray(schema))
        throw new Error("ajv implementation error");
      if (it.opts.discriminator && parentSchema.discriminator)
        return;
      const schArr = schema;
      const valid = gen.let("valid", false);
      const passing = gen.let("passing", null);
      const schValid = gen.name("_valid");
      cxt.setParams({ passing });
      gen.block(validateOneOf);
      cxt.result(valid, () => cxt.reset(), () => cxt.error(true));
      function validateOneOf() {
        schArr.forEach((sch, i) => {
          let schCxt;
          if ((0, util_1.alwaysValidSchema)(it, sch)) {
            gen.var(schValid, true);
          } else {
            schCxt = cxt.subschema({
              keyword: "oneOf",
              schemaProp: i,
              compositeRule: true
            }, schValid);
          }
          if (i > 0) {
            gen.if((0, codegen_1._)`${schValid} && ${valid}`).assign(valid, false).assign(passing, (0, codegen_1._)`[${passing}, ${i}]`).else();
          }
          gen.if(schValid, () => {
            gen.assign(valid, true);
            gen.assign(passing, i);
            if (schCxt)
              cxt.mergeEvaluated(schCxt, codegen_1.Name);
          });
        });
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/allOf.js
var require_allOf = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var util_1 = require_util();
  var def = {
    keyword: "allOf",
    schemaType: "array",
    code(cxt) {
      const { gen, schema, it } = cxt;
      if (!Array.isArray(schema))
        throw new Error("ajv implementation error");
      const valid = gen.name("valid");
      schema.forEach((sch, i) => {
        if ((0, util_1.alwaysValidSchema)(it, sch))
          return;
        const schCxt = cxt.subschema({ keyword: "allOf", schemaProp: i }, valid);
        cxt.ok(valid);
        cxt.mergeEvaluated(schCxt);
      });
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/if.js
var require_if = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var error = {
    message: ({ params }) => (0, codegen_1.str)`must match "${params.ifClause}" schema`,
    params: ({ params }) => (0, codegen_1._)`{failingKeyword: ${params.ifClause}}`
  };
  var def = {
    keyword: "if",
    schemaType: ["object", "boolean"],
    trackErrors: true,
    error,
    code(cxt) {
      const { gen, parentSchema, it } = cxt;
      if (parentSchema.then === undefined && parentSchema.else === undefined) {
        (0, util_1.checkStrictMode)(it, '"if" without "then" and "else" is ignored');
      }
      const hasThen = hasSchema(it, "then");
      const hasElse = hasSchema(it, "else");
      if (!hasThen && !hasElse)
        return;
      const valid = gen.let("valid", true);
      const schValid = gen.name("_valid");
      validateIf();
      cxt.reset();
      if (hasThen && hasElse) {
        const ifClause = gen.let("ifClause");
        cxt.setParams({ ifClause });
        gen.if(schValid, validateClause("then", ifClause), validateClause("else", ifClause));
      } else if (hasThen) {
        gen.if(schValid, validateClause("then"));
      } else {
        gen.if((0, codegen_1.not)(schValid), validateClause("else"));
      }
      cxt.pass(valid, () => cxt.error(true));
      function validateIf() {
        const schCxt = cxt.subschema({
          keyword: "if",
          compositeRule: true,
          createErrors: false,
          allErrors: false
        }, schValid);
        cxt.mergeEvaluated(schCxt);
      }
      function validateClause(keyword, ifClause) {
        return () => {
          const schCxt = cxt.subschema({ keyword }, schValid);
          gen.assign(valid, schValid);
          cxt.mergeValidEvaluated(schCxt, valid);
          if (ifClause)
            gen.assign(ifClause, (0, codegen_1._)`${keyword}`);
          else
            cxt.setParams({ ifClause: keyword });
        };
      }
    }
  };
  function hasSchema(it, keyword) {
    const schema = it.schema[keyword];
    return schema !== undefined && !(0, util_1.alwaysValidSchema)(it, schema);
  }
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/thenElse.js
var require_thenElse = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var util_1 = require_util();
  var def = {
    keyword: ["then", "else"],
    schemaType: ["object", "boolean"],
    code({ keyword, parentSchema, it }) {
      if (parentSchema.if === undefined)
        (0, util_1.checkStrictMode)(it, `"${keyword}" without "if" is ignored`);
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/index.js
var require_applicator = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var additionalItems_1 = require_additionalItems();
  var prefixItems_1 = require_prefixItems();
  var items_1 = require_items();
  var items2020_1 = require_items2020();
  var contains_1 = require_contains();
  var dependencies_1 = require_dependencies();
  var propertyNames_1 = require_propertyNames();
  var additionalProperties_1 = require_additionalProperties();
  var properties_1 = require_properties();
  var patternProperties_1 = require_patternProperties();
  var not_1 = require_not();
  var anyOf_1 = require_anyOf();
  var oneOf_1 = require_oneOf();
  var allOf_1 = require_allOf();
  var if_1 = require_if();
  var thenElse_1 = require_thenElse();
  function getApplicator(draft2020 = false) {
    const applicator = [
      not_1.default,
      anyOf_1.default,
      oneOf_1.default,
      allOf_1.default,
      if_1.default,
      thenElse_1.default,
      propertyNames_1.default,
      additionalProperties_1.default,
      dependencies_1.default,
      properties_1.default,
      patternProperties_1.default
    ];
    if (draft2020)
      applicator.push(prefixItems_1.default, items2020_1.default);
    else
      applicator.push(additionalItems_1.default, items_1.default);
    applicator.push(contains_1.default);
    return applicator;
  }
  exports.default = getApplicator;
});

// node_modules/ajv/dist/vocabularies/dynamic/dynamicAnchor.js
var require_dynamicAnchor = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.dynamicAnchor = undefined;
  var codegen_1 = require_codegen();
  var names_1 = require_names();
  var compile_1 = require_compile();
  var ref_1 = require_ref();
  var def = {
    keyword: "$dynamicAnchor",
    schemaType: "string",
    code: (cxt) => dynamicAnchor(cxt, cxt.schema)
  };
  function dynamicAnchor(cxt, anchor) {
    const { gen, it } = cxt;
    it.schemaEnv.root.dynamicAnchors[anchor] = true;
    const v = (0, codegen_1._)`${names_1.default.dynamicAnchors}${(0, codegen_1.getProperty)(anchor)}`;
    const validate = it.errSchemaPath === "#" ? it.validateName : _getValidate(cxt);
    gen.if((0, codegen_1._)`!${v}`, () => gen.assign(v, validate));
  }
  exports.dynamicAnchor = dynamicAnchor;
  function _getValidate(cxt) {
    const { schemaEnv, schema, self } = cxt.it;
    const { root, baseId, localRefs, meta } = schemaEnv.root;
    const { schemaId } = self.opts;
    const sch = new compile_1.SchemaEnv({ schema, schemaId, root, baseId, localRefs, meta });
    compile_1.compileSchema.call(self, sch);
    return (0, ref_1.getValidate)(cxt, sch);
  }
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/dynamic/dynamicRef.js
var require_dynamicRef = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.dynamicRef = undefined;
  var codegen_1 = require_codegen();
  var names_1 = require_names();
  var ref_1 = require_ref();
  var def = {
    keyword: "$dynamicRef",
    schemaType: "string",
    code: (cxt) => dynamicRef(cxt, cxt.schema)
  };
  function dynamicRef(cxt, ref) {
    const { gen, keyword, it } = cxt;
    if (ref[0] !== "#")
      throw new Error(`"${keyword}" only supports hash fragment reference`);
    const anchor = ref.slice(1);
    if (it.allErrors) {
      _dynamicRef();
    } else {
      const valid = gen.let("valid", false);
      _dynamicRef(valid);
      cxt.ok(valid);
    }
    function _dynamicRef(valid) {
      if (it.schemaEnv.root.dynamicAnchors[anchor]) {
        const v = gen.let("_v", (0, codegen_1._)`${names_1.default.dynamicAnchors}${(0, codegen_1.getProperty)(anchor)}`);
        gen.if(v, _callRef(v, valid), _callRef(it.validateName, valid));
      } else {
        _callRef(it.validateName, valid)();
      }
    }
    function _callRef(validate, valid) {
      return valid ? () => gen.block(() => {
        (0, ref_1.callRef)(cxt, validate);
        gen.let(valid, true);
      }) : () => (0, ref_1.callRef)(cxt, validate);
    }
  }
  exports.dynamicRef = dynamicRef;
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/dynamic/recursiveAnchor.js
var require_recursiveAnchor = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var dynamicAnchor_1 = require_dynamicAnchor();
  var util_1 = require_util();
  var def = {
    keyword: "$recursiveAnchor",
    schemaType: "boolean",
    code(cxt) {
      if (cxt.schema)
        (0, dynamicAnchor_1.dynamicAnchor)(cxt, "");
      else
        (0, util_1.checkStrictMode)(cxt.it, "$recursiveAnchor: false is ignored");
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/dynamic/recursiveRef.js
var require_recursiveRef = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var dynamicRef_1 = require_dynamicRef();
  var def = {
    keyword: "$recursiveRef",
    schemaType: "string",
    code: (cxt) => (0, dynamicRef_1.dynamicRef)(cxt, cxt.schema)
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/dynamic/index.js
var require_dynamic = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var dynamicAnchor_1 = require_dynamicAnchor();
  var dynamicRef_1 = require_dynamicRef();
  var recursiveAnchor_1 = require_recursiveAnchor();
  var recursiveRef_1 = require_recursiveRef();
  var dynamic = [dynamicAnchor_1.default, dynamicRef_1.default, recursiveAnchor_1.default, recursiveRef_1.default];
  exports.default = dynamic;
});

// node_modules/ajv/dist/vocabularies/validation/dependentRequired.js
var require_dependentRequired = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var dependencies_1 = require_dependencies();
  var def = {
    keyword: "dependentRequired",
    type: "object",
    schemaType: "object",
    error: dependencies_1.error,
    code: (cxt) => (0, dependencies_1.validatePropertyDeps)(cxt)
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/applicator/dependentSchemas.js
var require_dependentSchemas = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var dependencies_1 = require_dependencies();
  var def = {
    keyword: "dependentSchemas",
    type: "object",
    schemaType: "object",
    code: (cxt) => (0, dependencies_1.validateSchemaDeps)(cxt)
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/validation/limitContains.js
var require_limitContains = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var util_1 = require_util();
  var def = {
    keyword: ["maxContains", "minContains"],
    type: "array",
    schemaType: "number",
    code({ keyword, parentSchema, it }) {
      if (parentSchema.contains === undefined) {
        (0, util_1.checkStrictMode)(it, `"${keyword}" without "contains" is ignored`);
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/next.js
var require_next = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var dependentRequired_1 = require_dependentRequired();
  var dependentSchemas_1 = require_dependentSchemas();
  var limitContains_1 = require_limitContains();
  var next = [dependentRequired_1.default, dependentSchemas_1.default, limitContains_1.default];
  exports.default = next;
});

// node_modules/ajv/dist/vocabularies/unevaluated/unevaluatedProperties.js
var require_unevaluatedProperties = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var names_1 = require_names();
  var error = {
    message: "must NOT have unevaluated properties",
    params: ({ params }) => (0, codegen_1._)`{unevaluatedProperty: ${params.unevaluatedProperty}}`
  };
  var def = {
    keyword: "unevaluatedProperties",
    type: "object",
    schemaType: ["boolean", "object"],
    trackErrors: true,
    error,
    code(cxt) {
      const { gen, schema, data, errsCount, it } = cxt;
      if (!errsCount)
        throw new Error("ajv implementation error");
      const { allErrors, props } = it;
      if (props instanceof codegen_1.Name) {
        gen.if((0, codegen_1._)`${props} !== true`, () => gen.forIn("key", data, (key) => gen.if(unevaluatedDynamic(props, key), () => unevaluatedPropCode(key))));
      } else if (props !== true) {
        gen.forIn("key", data, (key) => props === undefined ? unevaluatedPropCode(key) : gen.if(unevaluatedStatic(props, key), () => unevaluatedPropCode(key)));
      }
      it.props = true;
      cxt.ok((0, codegen_1._)`${errsCount} === ${names_1.default.errors}`);
      function unevaluatedPropCode(key) {
        if (schema === false) {
          cxt.setParams({ unevaluatedProperty: key });
          cxt.error();
          if (!allErrors)
            gen.break();
          return;
        }
        if (!(0, util_1.alwaysValidSchema)(it, schema)) {
          const valid = gen.name("valid");
          cxt.subschema({
            keyword: "unevaluatedProperties",
            dataProp: key,
            dataPropType: util_1.Type.Str
          }, valid);
          if (!allErrors)
            gen.if((0, codegen_1.not)(valid), () => gen.break());
        }
      }
      function unevaluatedDynamic(evaluatedProps, key) {
        return (0, codegen_1._)`!${evaluatedProps} || !${evaluatedProps}[${key}]`;
      }
      function unevaluatedStatic(evaluatedProps, key) {
        const ps = [];
        for (const p in evaluatedProps) {
          if (evaluatedProps[p] === true)
            ps.push((0, codegen_1._)`${key} !== ${p}`);
        }
        return (0, codegen_1.and)(...ps);
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/unevaluated/unevaluatedItems.js
var require_unevaluatedItems = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var util_1 = require_util();
  var error = {
    message: ({ params: { len } }) => (0, codegen_1.str)`must NOT have more than ${len} items`,
    params: ({ params: { len } }) => (0, codegen_1._)`{limit: ${len}}`
  };
  var def = {
    keyword: "unevaluatedItems",
    type: "array",
    schemaType: ["boolean", "object"],
    error,
    code(cxt) {
      const { gen, schema, data, it } = cxt;
      const items = it.items || 0;
      if (items === true)
        return;
      const len = gen.const("len", (0, codegen_1._)`${data}.length`);
      if (schema === false) {
        cxt.setParams({ len: items });
        cxt.fail((0, codegen_1._)`${len} > ${items}`);
      } else if (typeof schema == "object" && !(0, util_1.alwaysValidSchema)(it, schema)) {
        const valid = gen.var("valid", (0, codegen_1._)`${len} <= ${items}`);
        gen.if((0, codegen_1.not)(valid), () => validateItems(valid, items));
        cxt.ok(valid);
      }
      it.items = true;
      function validateItems(valid, from) {
        gen.forRange("i", from, len, (i) => {
          cxt.subschema({ keyword: "unevaluatedItems", dataProp: i, dataPropType: util_1.Type.Num }, valid);
          if (!it.allErrors)
            gen.if((0, codegen_1.not)(valid), () => gen.break());
        });
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/unevaluated/index.js
var require_unevaluated = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var unevaluatedProperties_1 = require_unevaluatedProperties();
  var unevaluatedItems_1 = require_unevaluatedItems();
  var unevaluated = [unevaluatedProperties_1.default, unevaluatedItems_1.default];
  exports.default = unevaluated;
});

// node_modules/ajv/dist/vocabularies/format/format.js
var require_format = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var error = {
    message: ({ schemaCode }) => (0, codegen_1.str)`must match format "${schemaCode}"`,
    params: ({ schemaCode }) => (0, codegen_1._)`{format: ${schemaCode}}`
  };
  var def = {
    keyword: "format",
    type: ["number", "string"],
    schemaType: "string",
    $data: true,
    error,
    code(cxt, ruleType) {
      const { gen, data, $data, schema, schemaCode, it } = cxt;
      const { opts, errSchemaPath, schemaEnv, self } = it;
      if (!opts.validateFormats)
        return;
      if ($data)
        validate$DataFormat();
      else
        validateFormat();
      function validate$DataFormat() {
        const fmts = gen.scopeValue("formats", {
          ref: self.formats,
          code: opts.code.formats
        });
        const fDef = gen.const("fDef", (0, codegen_1._)`${fmts}[${schemaCode}]`);
        const fType = gen.let("fType");
        const format = gen.let("format");
        gen.if((0, codegen_1._)`typeof ${fDef} == "object" && !(${fDef} instanceof RegExp)`, () => gen.assign(fType, (0, codegen_1._)`${fDef}.type || "string"`).assign(format, (0, codegen_1._)`${fDef}.validate`), () => gen.assign(fType, (0, codegen_1._)`"string"`).assign(format, fDef));
        cxt.fail$data((0, codegen_1.or)(unknownFmt(), invalidFmt()));
        function unknownFmt() {
          if (opts.strictSchema === false)
            return codegen_1.nil;
          return (0, codegen_1._)`${schemaCode} && !${format}`;
        }
        function invalidFmt() {
          const callFormat = schemaEnv.$async ? (0, codegen_1._)`(${fDef}.async ? await ${format}(${data}) : ${format}(${data}))` : (0, codegen_1._)`${format}(${data})`;
          const validData = (0, codegen_1._)`(typeof ${format} == "function" ? ${callFormat} : ${format}.test(${data}))`;
          return (0, codegen_1._)`${format} && ${format} !== true && ${fType} === ${ruleType} && !${validData}`;
        }
      }
      function validateFormat() {
        const formatDef = self.formats[schema];
        if (!formatDef) {
          unknownFormat();
          return;
        }
        if (formatDef === true)
          return;
        const [fmtType, format, fmtRef] = getFormat(formatDef);
        if (fmtType === ruleType)
          cxt.pass(validCondition());
        function unknownFormat() {
          if (opts.strictSchema === false) {
            self.logger.warn(unknownMsg());
            return;
          }
          throw new Error(unknownMsg());
          function unknownMsg() {
            return `unknown format "${schema}" ignored in schema at path "${errSchemaPath}"`;
          }
        }
        function getFormat(fmtDef) {
          const code = fmtDef instanceof RegExp ? (0, codegen_1.regexpCode)(fmtDef) : opts.code.formats ? (0, codegen_1._)`${opts.code.formats}${(0, codegen_1.getProperty)(schema)}` : undefined;
          const fmt = gen.scopeValue("formats", { key: schema, ref: fmtDef, code });
          if (typeof fmtDef == "object" && !(fmtDef instanceof RegExp)) {
            return [fmtDef.type || "string", fmtDef.validate, (0, codegen_1._)`${fmt}.validate`];
          }
          return ["string", fmtDef, fmt];
        }
        function validCondition() {
          if (typeof formatDef == "object" && !(formatDef instanceof RegExp) && formatDef.async) {
            if (!schemaEnv.$async)
              throw new Error("async format in sync schema");
            return (0, codegen_1._)`await ${fmtRef}(${data})`;
          }
          return typeof format == "function" ? (0, codegen_1._)`${fmtRef}(${data})` : (0, codegen_1._)`${fmtRef}.test(${data})`;
        }
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/vocabularies/format/index.js
var require_format2 = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var format_1 = require_format();
  var format = [format_1.default];
  exports.default = format;
});

// node_modules/ajv/dist/vocabularies/metadata.js
var require_metadata = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.contentVocabulary = exports.metadataVocabulary = undefined;
  exports.metadataVocabulary = [
    "title",
    "description",
    "default",
    "deprecated",
    "readOnly",
    "writeOnly",
    "examples"
  ];
  exports.contentVocabulary = [
    "contentMediaType",
    "contentEncoding",
    "contentSchema"
  ];
});

// node_modules/ajv/dist/vocabularies/draft2020.js
var require_draft2020 = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var core_1 = require_core2();
  var validation_1 = require_validation();
  var applicator_1 = require_applicator();
  var dynamic_1 = require_dynamic();
  var next_1 = require_next();
  var unevaluated_1 = require_unevaluated();
  var format_1 = require_format2();
  var metadata_1 = require_metadata();
  var draft2020Vocabularies = [
    dynamic_1.default,
    core_1.default,
    validation_1.default,
    (0, applicator_1.default)(true),
    format_1.default,
    metadata_1.metadataVocabulary,
    metadata_1.contentVocabulary,
    next_1.default,
    unevaluated_1.default
  ];
  exports.default = draft2020Vocabularies;
});

// node_modules/ajv/dist/vocabularies/discriminator/types.js
var require_types = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.DiscrError = undefined;
  var DiscrError;
  (function(DiscrError2) {
    DiscrError2["Tag"] = "tag";
    DiscrError2["Mapping"] = "mapping";
  })(DiscrError || (exports.DiscrError = DiscrError = {}));
});

// node_modules/ajv/dist/vocabularies/discriminator/index.js
var require_discriminator = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var codegen_1 = require_codegen();
  var types_1 = require_types();
  var compile_1 = require_compile();
  var ref_error_1 = require_ref_error();
  var util_1 = require_util();
  var error = {
    message: ({ params: { discrError, tagName } }) => discrError === types_1.DiscrError.Tag ? `tag "${tagName}" must be string` : `value of tag "${tagName}" must be in oneOf`,
    params: ({ params: { discrError, tag, tagName } }) => (0, codegen_1._)`{error: ${discrError}, tag: ${tagName}, tagValue: ${tag}}`
  };
  var def = {
    keyword: "discriminator",
    type: "object",
    schemaType: "object",
    error,
    code(cxt) {
      const { gen, data, schema, parentSchema, it } = cxt;
      const { oneOf } = parentSchema;
      if (!it.opts.discriminator) {
        throw new Error("discriminator: requires discriminator option");
      }
      const tagName = schema.propertyName;
      if (typeof tagName != "string")
        throw new Error("discriminator: requires propertyName");
      if (schema.mapping)
        throw new Error("discriminator: mapping is not supported");
      if (!oneOf)
        throw new Error("discriminator: requires oneOf keyword");
      const valid = gen.let("valid", false);
      const tag = gen.const("tag", (0, codegen_1._)`${data}${(0, codegen_1.getProperty)(tagName)}`);
      gen.if((0, codegen_1._)`typeof ${tag} == "string"`, () => validateMapping(), () => cxt.error(false, { discrError: types_1.DiscrError.Tag, tag, tagName }));
      cxt.ok(valid);
      function validateMapping() {
        const mapping = getMapping();
        gen.if(false);
        for (const tagValue in mapping) {
          gen.elseIf((0, codegen_1._)`${tag} === ${tagValue}`);
          gen.assign(valid, applyTagSchema(mapping[tagValue]));
        }
        gen.else();
        cxt.error(false, { discrError: types_1.DiscrError.Mapping, tag, tagName });
        gen.endIf();
      }
      function applyTagSchema(schemaProp) {
        const _valid = gen.name("valid");
        const schCxt = cxt.subschema({ keyword: "oneOf", schemaProp }, _valid);
        cxt.mergeEvaluated(schCxt, codegen_1.Name);
        return _valid;
      }
      function getMapping() {
        var _a;
        const oneOfMapping = {};
        const topRequired = hasRequired(parentSchema);
        let tagRequired = true;
        for (let i = 0;i < oneOf.length; i++) {
          let sch = oneOf[i];
          if ((sch === null || sch === undefined ? undefined : sch.$ref) && !(0, util_1.schemaHasRulesButRef)(sch, it.self.RULES)) {
            const ref = sch.$ref;
            sch = compile_1.resolveRef.call(it.self, it.schemaEnv.root, it.baseId, ref);
            if (sch instanceof compile_1.SchemaEnv)
              sch = sch.schema;
            if (sch === undefined)
              throw new ref_error_1.default(it.opts.uriResolver, it.baseId, ref);
          }
          const propSch = (_a = sch === null || sch === undefined ? undefined : sch.properties) === null || _a === undefined ? undefined : _a[tagName];
          if (typeof propSch != "object") {
            throw new Error(`discriminator: oneOf subschemas (or referenced schemas) must have "properties/${tagName}"`);
          }
          tagRequired = tagRequired && (topRequired || hasRequired(sch));
          addMappings(propSch, i);
        }
        if (!tagRequired)
          throw new Error(`discriminator: "${tagName}" must be required`);
        return oneOfMapping;
        function hasRequired({ required }) {
          return Array.isArray(required) && required.includes(tagName);
        }
        function addMappings(sch, i) {
          if (sch.const) {
            addMapping(sch.const, i);
          } else if (sch.enum) {
            for (const tagValue of sch.enum) {
              addMapping(tagValue, i);
            }
          } else {
            throw new Error(`discriminator: "properties/${tagName}" must have "const" or "enum"`);
          }
        }
        function addMapping(tagValue, i) {
          if (typeof tagValue != "string" || tagValue in oneOfMapping) {
            throw new Error(`discriminator: "${tagName}" values must be unique strings`);
          }
          oneOfMapping[tagValue] = i;
        }
      }
    }
  };
  exports.default = def;
});

// node_modules/ajv/dist/refs/json-schema-2020-12/schema.json
var require_schema = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/schema",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/core": true,
      "https://json-schema.org/draft/2020-12/vocab/applicator": true,
      "https://json-schema.org/draft/2020-12/vocab/unevaluated": true,
      "https://json-schema.org/draft/2020-12/vocab/validation": true,
      "https://json-schema.org/draft/2020-12/vocab/meta-data": true,
      "https://json-schema.org/draft/2020-12/vocab/format-annotation": true,
      "https://json-schema.org/draft/2020-12/vocab/content": true
    },
    $dynamicAnchor: "meta",
    title: "Core and Validation specifications meta-schema",
    allOf: [
      { $ref: "meta/core" },
      { $ref: "meta/applicator" },
      { $ref: "meta/unevaluated" },
      { $ref: "meta/validation" },
      { $ref: "meta/meta-data" },
      { $ref: "meta/format-annotation" },
      { $ref: "meta/content" }
    ],
    type: ["object", "boolean"],
    $comment: "This meta-schema also defines keywords that have appeared in previous drafts in order to prevent incompatible extensions as they remain in common use.",
    properties: {
      definitions: {
        $comment: '"definitions" has been replaced by "$defs".',
        type: "object",
        additionalProperties: { $dynamicRef: "#meta" },
        deprecated: true,
        default: {}
      },
      dependencies: {
        $comment: '"dependencies" has been split and replaced by "dependentSchemas" and "dependentRequired" in order to serve their differing semantics.',
        type: "object",
        additionalProperties: {
          anyOf: [{ $dynamicRef: "#meta" }, { $ref: "meta/validation#/$defs/stringArray" }]
        },
        deprecated: true,
        default: {}
      },
      $recursiveAnchor: {
        $comment: '"$recursiveAnchor" has been replaced by "$dynamicAnchor".',
        $ref: "meta/core#/$defs/anchorString",
        deprecated: true
      },
      $recursiveRef: {
        $comment: '"$recursiveRef" has been replaced by "$dynamicRef".',
        $ref: "meta/core#/$defs/uriReferenceString",
        deprecated: true
      }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/meta/applicator.json
var require_applicator2 = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/meta/applicator",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/applicator": true
    },
    $dynamicAnchor: "meta",
    title: "Applicator vocabulary meta-schema",
    type: ["object", "boolean"],
    properties: {
      prefixItems: { $ref: "#/$defs/schemaArray" },
      items: { $dynamicRef: "#meta" },
      contains: { $dynamicRef: "#meta" },
      additionalProperties: { $dynamicRef: "#meta" },
      properties: {
        type: "object",
        additionalProperties: { $dynamicRef: "#meta" },
        default: {}
      },
      patternProperties: {
        type: "object",
        additionalProperties: { $dynamicRef: "#meta" },
        propertyNames: { format: "regex" },
        default: {}
      },
      dependentSchemas: {
        type: "object",
        additionalProperties: { $dynamicRef: "#meta" },
        default: {}
      },
      propertyNames: { $dynamicRef: "#meta" },
      if: { $dynamicRef: "#meta" },
      then: { $dynamicRef: "#meta" },
      else: { $dynamicRef: "#meta" },
      allOf: { $ref: "#/$defs/schemaArray" },
      anyOf: { $ref: "#/$defs/schemaArray" },
      oneOf: { $ref: "#/$defs/schemaArray" },
      not: { $dynamicRef: "#meta" }
    },
    $defs: {
      schemaArray: {
        type: "array",
        minItems: 1,
        items: { $dynamicRef: "#meta" }
      }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/meta/unevaluated.json
var require_unevaluated2 = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/meta/unevaluated",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/unevaluated": true
    },
    $dynamicAnchor: "meta",
    title: "Unevaluated applicator vocabulary meta-schema",
    type: ["object", "boolean"],
    properties: {
      unevaluatedItems: { $dynamicRef: "#meta" },
      unevaluatedProperties: { $dynamicRef: "#meta" }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/meta/content.json
var require_content = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/meta/content",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/content": true
    },
    $dynamicAnchor: "meta",
    title: "Content vocabulary meta-schema",
    type: ["object", "boolean"],
    properties: {
      contentEncoding: { type: "string" },
      contentMediaType: { type: "string" },
      contentSchema: { $dynamicRef: "#meta" }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/meta/core.json
var require_core3 = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/meta/core",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/core": true
    },
    $dynamicAnchor: "meta",
    title: "Core vocabulary meta-schema",
    type: ["object", "boolean"],
    properties: {
      $id: {
        $ref: "#/$defs/uriReferenceString",
        $comment: "Non-empty fragments not allowed.",
        pattern: "^[^#]*#?$"
      },
      $schema: { $ref: "#/$defs/uriString" },
      $ref: { $ref: "#/$defs/uriReferenceString" },
      $anchor: { $ref: "#/$defs/anchorString" },
      $dynamicRef: { $ref: "#/$defs/uriReferenceString" },
      $dynamicAnchor: { $ref: "#/$defs/anchorString" },
      $vocabulary: {
        type: "object",
        propertyNames: { $ref: "#/$defs/uriString" },
        additionalProperties: {
          type: "boolean"
        }
      },
      $comment: {
        type: "string"
      },
      $defs: {
        type: "object",
        additionalProperties: { $dynamicRef: "#meta" }
      }
    },
    $defs: {
      anchorString: {
        type: "string",
        pattern: "^[A-Za-z_][-A-Za-z0-9._]*$"
      },
      uriString: {
        type: "string",
        format: "uri"
      },
      uriReferenceString: {
        type: "string",
        format: "uri-reference"
      }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/meta/format-annotation.json
var require_format_annotation = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/meta/format-annotation",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/format-annotation": true
    },
    $dynamicAnchor: "meta",
    title: "Format vocabulary meta-schema for annotation results",
    type: ["object", "boolean"],
    properties: {
      format: { type: "string" }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/meta/meta-data.json
var require_meta_data = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/meta/meta-data",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/meta-data": true
    },
    $dynamicAnchor: "meta",
    title: "Meta-data vocabulary meta-schema",
    type: ["object", "boolean"],
    properties: {
      title: {
        type: "string"
      },
      description: {
        type: "string"
      },
      default: true,
      deprecated: {
        type: "boolean",
        default: false
      },
      readOnly: {
        type: "boolean",
        default: false
      },
      writeOnly: {
        type: "boolean",
        default: false
      },
      examples: {
        type: "array",
        items: true
      }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/meta/validation.json
var require_validation2 = __commonJS((exports, module) => {
  module.exports = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "https://json-schema.org/draft/2020-12/meta/validation",
    $vocabulary: {
      "https://json-schema.org/draft/2020-12/vocab/validation": true
    },
    $dynamicAnchor: "meta",
    title: "Validation vocabulary meta-schema",
    type: ["object", "boolean"],
    properties: {
      type: {
        anyOf: [
          { $ref: "#/$defs/simpleTypes" },
          {
            type: "array",
            items: { $ref: "#/$defs/simpleTypes" },
            minItems: 1,
            uniqueItems: true
          }
        ]
      },
      const: true,
      enum: {
        type: "array",
        items: true
      },
      multipleOf: {
        type: "number",
        exclusiveMinimum: 0
      },
      maximum: {
        type: "number"
      },
      exclusiveMaximum: {
        type: "number"
      },
      minimum: {
        type: "number"
      },
      exclusiveMinimum: {
        type: "number"
      },
      maxLength: { $ref: "#/$defs/nonNegativeInteger" },
      minLength: { $ref: "#/$defs/nonNegativeIntegerDefault0" },
      pattern: {
        type: "string",
        format: "regex"
      },
      maxItems: { $ref: "#/$defs/nonNegativeInteger" },
      minItems: { $ref: "#/$defs/nonNegativeIntegerDefault0" },
      uniqueItems: {
        type: "boolean",
        default: false
      },
      maxContains: { $ref: "#/$defs/nonNegativeInteger" },
      minContains: {
        $ref: "#/$defs/nonNegativeInteger",
        default: 1
      },
      maxProperties: { $ref: "#/$defs/nonNegativeInteger" },
      minProperties: { $ref: "#/$defs/nonNegativeIntegerDefault0" },
      required: { $ref: "#/$defs/stringArray" },
      dependentRequired: {
        type: "object",
        additionalProperties: {
          $ref: "#/$defs/stringArray"
        }
      }
    },
    $defs: {
      nonNegativeInteger: {
        type: "integer",
        minimum: 0
      },
      nonNegativeIntegerDefault0: {
        $ref: "#/$defs/nonNegativeInteger",
        default: 0
      },
      simpleTypes: {
        enum: ["array", "boolean", "integer", "null", "number", "object", "string"]
      },
      stringArray: {
        type: "array",
        items: { type: "string" },
        uniqueItems: true,
        default: []
      }
    }
  };
});

// node_modules/ajv/dist/refs/json-schema-2020-12/index.js
var require_json_schema_2020_12 = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var metaSchema = require_schema();
  var applicator = require_applicator2();
  var unevaluated = require_unevaluated2();
  var content = require_content();
  var core = require_core3();
  var format = require_format_annotation();
  var metadata = require_meta_data();
  var validation = require_validation2();
  var META_SUPPORT_DATA = ["/properties"];
  function addMetaSchema2020($data) {
    [
      metaSchema,
      applicator,
      unevaluated,
      content,
      core,
      with$data(this, format),
      metadata,
      with$data(this, validation)
    ].forEach((sch) => this.addMetaSchema(sch, undefined, false));
    return this;
    function with$data(ajv, sch) {
      return $data ? ajv.$dataMetaSchema(sch, META_SUPPORT_DATA) : sch;
    }
  }
  exports.default = addMetaSchema2020;
});

// node_modules/ajv/dist/2020.js
var require_2020 = __commonJS((exports, module) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.MissingRefError = exports.ValidationError = exports.CodeGen = exports.Name = exports.nil = exports.stringify = exports.str = exports._ = exports.KeywordCxt = exports.Ajv2020 = undefined;
  var core_1 = require_core();
  var draft2020_1 = require_draft2020();
  var discriminator_1 = require_discriminator();
  var json_schema_2020_12_1 = require_json_schema_2020_12();
  var META_SCHEMA_ID = "https://json-schema.org/draft/2020-12/schema";

  class Ajv2020 extends core_1.default {
    constructor(opts = {}) {
      super({
        ...opts,
        dynamicRef: true,
        next: true,
        unevaluated: true
      });
    }
    _addVocabularies() {
      super._addVocabularies();
      draft2020_1.default.forEach((v) => this.addVocabulary(v));
      if (this.opts.discriminator)
        this.addKeyword(discriminator_1.default);
    }
    _addDefaultMetaSchema() {
      super._addDefaultMetaSchema();
      const { $data, meta } = this.opts;
      if (!meta)
        return;
      json_schema_2020_12_1.default.call(this, $data);
      this.refs["http://json-schema.org/schema"] = META_SCHEMA_ID;
    }
    defaultMeta() {
      return this.opts.defaultMeta = super.defaultMeta() || (this.getSchema(META_SCHEMA_ID) ? META_SCHEMA_ID : undefined);
    }
  }
  exports.Ajv2020 = Ajv2020;
  module.exports = exports = Ajv2020;
  module.exports.Ajv2020 = Ajv2020;
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.default = Ajv2020;
  var validate_1 = require_validate();
  Object.defineProperty(exports, "KeywordCxt", { enumerable: true, get: function() {
    return validate_1.KeywordCxt;
  } });
  var codegen_1 = require_codegen();
  Object.defineProperty(exports, "_", { enumerable: true, get: function() {
    return codegen_1._;
  } });
  Object.defineProperty(exports, "str", { enumerable: true, get: function() {
    return codegen_1.str;
  } });
  Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
    return codegen_1.stringify;
  } });
  Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
    return codegen_1.nil;
  } });
  Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
    return codegen_1.Name;
  } });
  Object.defineProperty(exports, "CodeGen", { enumerable: true, get: function() {
    return codegen_1.CodeGen;
  } });
  var validation_error_1 = require_validation_error();
  Object.defineProperty(exports, "ValidationError", { enumerable: true, get: function() {
    return validation_error_1.default;
  } });
  var ref_error_1 = require_ref_error();
  Object.defineProperty(exports, "MissingRefError", { enumerable: true, get: function() {
    return ref_error_1.default;
  } });
});

// node_modules/ajv-formats/dist/formats.js
var require_formats = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.formatNames = exports.fastFormats = exports.fullFormats = undefined;
  function fmtDef(validate, compare) {
    return { validate, compare };
  }
  exports.fullFormats = {
    date: fmtDef(date, compareDate),
    time: fmtDef(getTime(true), compareTime),
    "date-time": fmtDef(getDateTime(true), compareDateTime),
    "iso-time": fmtDef(getTime(), compareIsoTime),
    "iso-date-time": fmtDef(getDateTime(), compareIsoDateTime),
    duration: /^P(?!$)((\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?|(\d+W)?)$/,
    uri,
    "uri-reference": /^(?:[a-z][a-z0-9+\-.]*:)?(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'"()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'"()*+,;=:@]|%[0-9a-f]{2})*)*)?(?:\?(?:[a-z0-9\-._~!$&'"()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'"()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i,
    "uri-template": /^(?:(?:[^\x00-\x20"'<>%\\^`{|}]|%[0-9a-f]{2})|\{[+#./;?&=,!@|]?(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?(?:,(?:[a-z0-9_]|%[0-9a-f]{2})+(?::[1-9][0-9]{0,3}|\*)?)*\})*$/i,
    url: /^(?:https?|ftp):\/\/(?:\S+(?::\S*)?@)?(?:(?!(?:10|127)(?:\.\d{1,3}){3})(?!(?:169\.254|192\.168)(?:\.\d{1,3}){2})(?!172\.(?:1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2})(?:[1-9]\d?|1\d\d|2[01]\d|22[0-3])(?:\.(?:1?\d{1,2}|2[0-4]\d|25[0-5])){2}(?:\.(?:[1-9]\d?|1\d\d|2[0-4]\d|25[0-4]))|(?:(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)(?:\.(?:[a-z0-9\u{00a1}-\u{ffff}]+-)*[a-z0-9\u{00a1}-\u{ffff}]+)*(?:\.(?:[a-z\u{00a1}-\u{ffff}]{2,})))(?::\d{2,5})?(?:\/[^\s]*)?$/iu,
    email: /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i,
    hostname: /^(?=.{1,253}\.?$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[-0-9a-z]{0,61}[0-9a-z])?)*\.?$/i,
    ipv4: /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/,
    ipv6: /^((([0-9a-f]{1,4}:){7}([0-9a-f]{1,4}|:))|(([0-9a-f]{1,4}:){6}(:[0-9a-f]{1,4}|((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9a-f]{1,4}:){5}(((:[0-9a-f]{1,4}){1,2})|:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3})|:))|(([0-9a-f]{1,4}:){4}(((:[0-9a-f]{1,4}){1,3})|((:[0-9a-f]{1,4})?:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){3}(((:[0-9a-f]{1,4}){1,4})|((:[0-9a-f]{1,4}){0,2}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){2}(((:[0-9a-f]{1,4}){1,5})|((:[0-9a-f]{1,4}){0,3}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(([0-9a-f]{1,4}:){1}(((:[0-9a-f]{1,4}){1,6})|((:[0-9a-f]{1,4}){0,4}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:))|(:(((:[0-9a-f]{1,4}){1,7})|((:[0-9a-f]{1,4}){0,5}:((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}))|:)))$/i,
    regex,
    uuid: /^(?:urn:uuid:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i,
    "json-pointer": /^(?:\/(?:[^~/]|~0|~1)*)*$/,
    "json-pointer-uri-fragment": /^#(?:\/(?:[a-z0-9_\-.!$&'()*+,;:=@]|%[0-9a-f]{2}|~0|~1)*)*$/i,
    "relative-json-pointer": /^(?:0|[1-9][0-9]*)(?:#|(?:\/(?:[^~/]|~0|~1)*)*)$/,
    byte,
    int32: { type: "number", validate: validateInt32 },
    int64: { type: "number", validate: validateInt64 },
    float: { type: "number", validate: validateNumber },
    double: { type: "number", validate: validateNumber },
    password: true,
    binary: true
  };
  exports.fastFormats = {
    ...exports.fullFormats,
    date: fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\d$/, compareDate),
    time: fmtDef(/^(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)$/i, compareTime),
    "date-time": fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\dt(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)$/i, compareDateTime),
    "iso-time": fmtDef(/^(?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)?$/i, compareIsoTime),
    "iso-date-time": fmtDef(/^\d\d\d\d-[0-1]\d-[0-3]\d[t\s](?:[0-2]\d:[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?(?:z|[+-]\d\d(?::?\d\d)?)?$/i, compareIsoDateTime),
    uri: /^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/)?[^\s]*$/i,
    "uri-reference": /^(?:(?:[a-z][a-z0-9+\-.]*:)?\/?\/)?(?:[^\\\s#][^\s#]*)?(?:#[^\\\s]*)?$/i,
    email: /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i
  };
  exports.formatNames = Object.keys(exports.fullFormats);
  function isLeapYear(year) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  }
  var DATE = /^(\d\d\d\d)-(\d\d)-(\d\d)$/;
  var DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function date(str) {
    const matches = DATE.exec(str);
    if (!matches)
      return false;
    const year = +matches[1];
    const month = +matches[2];
    const day = +matches[3];
    return month >= 1 && month <= 12 && day >= 1 && day <= (month === 2 && isLeapYear(year) ? 29 : DAYS[month]);
  }
  function compareDate(d1, d2) {
    if (!(d1 && d2))
      return;
    if (d1 > d2)
      return 1;
    if (d1 < d2)
      return -1;
    return 0;
  }
  var TIME = /^(\d\d):(\d\d):(\d\d(?:\.\d+)?)(z|([+-])(\d\d)(?::?(\d\d))?)?$/i;
  function getTime(strictTimeZone) {
    return function time(str) {
      const matches = TIME.exec(str);
      if (!matches)
        return false;
      const hr = +matches[1];
      const min = +matches[2];
      const sec = +matches[3];
      const tz = matches[4];
      const tzSign = matches[5] === "-" ? -1 : 1;
      const tzH = +(matches[6] || 0);
      const tzM = +(matches[7] || 0);
      if (tzH > 23 || tzM > 59 || strictTimeZone && !tz)
        return false;
      if (hr <= 23 && min <= 59 && sec < 60)
        return true;
      const utcMin = min - tzM * tzSign;
      const utcHr = hr - tzH * tzSign - (utcMin < 0 ? 1 : 0);
      return (utcHr === 23 || utcHr === -1) && (utcMin === 59 || utcMin === -1) && sec < 61;
    };
  }
  function compareTime(s1, s2) {
    if (!(s1 && s2))
      return;
    const t1 = new Date("2020-01-01T" + s1).valueOf();
    const t2 = new Date("2020-01-01T" + s2).valueOf();
    if (!(t1 && t2))
      return;
    return t1 - t2;
  }
  function compareIsoTime(t1, t2) {
    if (!(t1 && t2))
      return;
    const a1 = TIME.exec(t1);
    const a2 = TIME.exec(t2);
    if (!(a1 && a2))
      return;
    t1 = a1[1] + a1[2] + a1[3];
    t2 = a2[1] + a2[2] + a2[3];
    if (t1 > t2)
      return 1;
    if (t1 < t2)
      return -1;
    return 0;
  }
  var DATE_TIME_SEPARATOR = /t|\s/i;
  function getDateTime(strictTimeZone) {
    const time = getTime(strictTimeZone);
    return function date_time(str) {
      const dateTime = str.split(DATE_TIME_SEPARATOR);
      return dateTime.length === 2 && date(dateTime[0]) && time(dateTime[1]);
    };
  }
  function compareDateTime(dt1, dt2) {
    if (!(dt1 && dt2))
      return;
    const d1 = new Date(dt1).valueOf();
    const d2 = new Date(dt2).valueOf();
    if (!(d1 && d2))
      return;
    return d1 - d2;
  }
  function compareIsoDateTime(dt1, dt2) {
    if (!(dt1 && dt2))
      return;
    const [d1, t1] = dt1.split(DATE_TIME_SEPARATOR);
    const [d2, t2] = dt2.split(DATE_TIME_SEPARATOR);
    const res = compareDate(d1, d2);
    if (res === undefined)
      return;
    return res || compareTime(t1, t2);
  }
  var NOT_URI_FRAGMENT = /\/|:/;
  var URI = /^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)(?:\?(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i;
  function uri(str) {
    return NOT_URI_FRAGMENT.test(str) && URI.test(str);
  }
  var BYTE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/gm;
  function byte(str) {
    BYTE.lastIndex = 0;
    return BYTE.test(str);
  }
  var MIN_INT32 = -(2 ** 31);
  var MAX_INT32 = 2 ** 31 - 1;
  function validateInt32(value) {
    return Number.isInteger(value) && value <= MAX_INT32 && value >= MIN_INT32;
  }
  function validateInt64(value) {
    return Number.isInteger(value);
  }
  function validateNumber() {
    return true;
  }
  var Z_ANCHOR = /[^\\]\\Z/;
  function regex(str) {
    if (Z_ANCHOR.test(str))
      return false;
    try {
      new RegExp(str);
      return true;
    } catch (e) {
      return false;
    }
  }
});

// node_modules/ajv/dist/vocabularies/draft7.js
var require_draft7 = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var core_1 = require_core2();
  var validation_1 = require_validation();
  var applicator_1 = require_applicator();
  var format_1 = require_format2();
  var metadata_1 = require_metadata();
  var draft7Vocabularies = [
    core_1.default,
    validation_1.default,
    (0, applicator_1.default)(),
    format_1.default,
    metadata_1.metadataVocabulary,
    metadata_1.contentVocabulary
  ];
  exports.default = draft7Vocabularies;
});

// node_modules/ajv/dist/refs/json-schema-draft-07.json
var require_json_schema_draft_07 = __commonJS((exports, module) => {
  module.exports = {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: "http://json-schema.org/draft-07/schema#",
    title: "Core schema meta-schema",
    definitions: {
      schemaArray: {
        type: "array",
        minItems: 1,
        items: { $ref: "#" }
      },
      nonNegativeInteger: {
        type: "integer",
        minimum: 0
      },
      nonNegativeIntegerDefault0: {
        allOf: [{ $ref: "#/definitions/nonNegativeInteger" }, { default: 0 }]
      },
      simpleTypes: {
        enum: ["array", "boolean", "integer", "null", "number", "object", "string"]
      },
      stringArray: {
        type: "array",
        items: { type: "string" },
        uniqueItems: true,
        default: []
      }
    },
    type: ["object", "boolean"],
    properties: {
      $id: {
        type: "string",
        format: "uri-reference"
      },
      $schema: {
        type: "string",
        format: "uri"
      },
      $ref: {
        type: "string",
        format: "uri-reference"
      },
      $comment: {
        type: "string"
      },
      title: {
        type: "string"
      },
      description: {
        type: "string"
      },
      default: true,
      readOnly: {
        type: "boolean",
        default: false
      },
      examples: {
        type: "array",
        items: true
      },
      multipleOf: {
        type: "number",
        exclusiveMinimum: 0
      },
      maximum: {
        type: "number"
      },
      exclusiveMaximum: {
        type: "number"
      },
      minimum: {
        type: "number"
      },
      exclusiveMinimum: {
        type: "number"
      },
      maxLength: { $ref: "#/definitions/nonNegativeInteger" },
      minLength: { $ref: "#/definitions/nonNegativeIntegerDefault0" },
      pattern: {
        type: "string",
        format: "regex"
      },
      additionalItems: { $ref: "#" },
      items: {
        anyOf: [{ $ref: "#" }, { $ref: "#/definitions/schemaArray" }],
        default: true
      },
      maxItems: { $ref: "#/definitions/nonNegativeInteger" },
      minItems: { $ref: "#/definitions/nonNegativeIntegerDefault0" },
      uniqueItems: {
        type: "boolean",
        default: false
      },
      contains: { $ref: "#" },
      maxProperties: { $ref: "#/definitions/nonNegativeInteger" },
      minProperties: { $ref: "#/definitions/nonNegativeIntegerDefault0" },
      required: { $ref: "#/definitions/stringArray" },
      additionalProperties: { $ref: "#" },
      definitions: {
        type: "object",
        additionalProperties: { $ref: "#" },
        default: {}
      },
      properties: {
        type: "object",
        additionalProperties: { $ref: "#" },
        default: {}
      },
      patternProperties: {
        type: "object",
        additionalProperties: { $ref: "#" },
        propertyNames: { format: "regex" },
        default: {}
      },
      dependencies: {
        type: "object",
        additionalProperties: {
          anyOf: [{ $ref: "#" }, { $ref: "#/definitions/stringArray" }]
        }
      },
      propertyNames: { $ref: "#" },
      const: true,
      enum: {
        type: "array",
        items: true,
        minItems: 1,
        uniqueItems: true
      },
      type: {
        anyOf: [
          { $ref: "#/definitions/simpleTypes" },
          {
            type: "array",
            items: { $ref: "#/definitions/simpleTypes" },
            minItems: 1,
            uniqueItems: true
          }
        ]
      },
      format: { type: "string" },
      contentMediaType: { type: "string" },
      contentEncoding: { type: "string" },
      if: { $ref: "#" },
      then: { $ref: "#" },
      else: { $ref: "#" },
      allOf: { $ref: "#/definitions/schemaArray" },
      anyOf: { $ref: "#/definitions/schemaArray" },
      oneOf: { $ref: "#/definitions/schemaArray" },
      not: { $ref: "#" }
    },
    default: true
  };
});

// node_modules/ajv/dist/ajv.js
var require_ajv = __commonJS((exports, module) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.MissingRefError = exports.ValidationError = exports.CodeGen = exports.Name = exports.nil = exports.stringify = exports.str = exports._ = exports.KeywordCxt = exports.Ajv = undefined;
  var core_1 = require_core();
  var draft7_1 = require_draft7();
  var discriminator_1 = require_discriminator();
  var draft7MetaSchema = require_json_schema_draft_07();
  var META_SUPPORT_DATA = ["/properties"];
  var META_SCHEMA_ID = "http://json-schema.org/draft-07/schema";

  class Ajv extends core_1.default {
    _addVocabularies() {
      super._addVocabularies();
      draft7_1.default.forEach((v) => this.addVocabulary(v));
      if (this.opts.discriminator)
        this.addKeyword(discriminator_1.default);
    }
    _addDefaultMetaSchema() {
      super._addDefaultMetaSchema();
      if (!this.opts.meta)
        return;
      const metaSchema = this.opts.$data ? this.$dataMetaSchema(draft7MetaSchema, META_SUPPORT_DATA) : draft7MetaSchema;
      this.addMetaSchema(metaSchema, META_SCHEMA_ID, false);
      this.refs["http://json-schema.org/schema"] = META_SCHEMA_ID;
    }
    defaultMeta() {
      return this.opts.defaultMeta = super.defaultMeta() || (this.getSchema(META_SCHEMA_ID) ? META_SCHEMA_ID : undefined);
    }
  }
  exports.Ajv = Ajv;
  module.exports = exports = Ajv;
  module.exports.Ajv = Ajv;
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.default = Ajv;
  var validate_1 = require_validate();
  Object.defineProperty(exports, "KeywordCxt", { enumerable: true, get: function() {
    return validate_1.KeywordCxt;
  } });
  var codegen_1 = require_codegen();
  Object.defineProperty(exports, "_", { enumerable: true, get: function() {
    return codegen_1._;
  } });
  Object.defineProperty(exports, "str", { enumerable: true, get: function() {
    return codegen_1.str;
  } });
  Object.defineProperty(exports, "stringify", { enumerable: true, get: function() {
    return codegen_1.stringify;
  } });
  Object.defineProperty(exports, "nil", { enumerable: true, get: function() {
    return codegen_1.nil;
  } });
  Object.defineProperty(exports, "Name", { enumerable: true, get: function() {
    return codegen_1.Name;
  } });
  Object.defineProperty(exports, "CodeGen", { enumerable: true, get: function() {
    return codegen_1.CodeGen;
  } });
  var validation_error_1 = require_validation_error();
  Object.defineProperty(exports, "ValidationError", { enumerable: true, get: function() {
    return validation_error_1.default;
  } });
  var ref_error_1 = require_ref_error();
  Object.defineProperty(exports, "MissingRefError", { enumerable: true, get: function() {
    return ref_error_1.default;
  } });
});

// node_modules/ajv-formats/dist/limit.js
var require_limit = __commonJS((exports) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.formatLimitDefinition = undefined;
  var ajv_1 = require_ajv();
  var codegen_1 = require_codegen();
  var ops = codegen_1.operators;
  var KWDs = {
    formatMaximum: { okStr: "<=", ok: ops.LTE, fail: ops.GT },
    formatMinimum: { okStr: ">=", ok: ops.GTE, fail: ops.LT },
    formatExclusiveMaximum: { okStr: "<", ok: ops.LT, fail: ops.GTE },
    formatExclusiveMinimum: { okStr: ">", ok: ops.GT, fail: ops.LTE }
  };
  var error = {
    message: ({ keyword, schemaCode }) => (0, codegen_1.str)`should be ${KWDs[keyword].okStr} ${schemaCode}`,
    params: ({ keyword, schemaCode }) => (0, codegen_1._)`{comparison: ${KWDs[keyword].okStr}, limit: ${schemaCode}}`
  };
  exports.formatLimitDefinition = {
    keyword: Object.keys(KWDs),
    type: "string",
    schemaType: "string",
    $data: true,
    error,
    code(cxt) {
      const { gen, data, schemaCode, keyword, it } = cxt;
      const { opts, self } = it;
      if (!opts.validateFormats)
        return;
      const fCxt = new ajv_1.KeywordCxt(it, self.RULES.all.format.definition, "format");
      if (fCxt.$data)
        validate$DataFormat();
      else
        validateFormat();
      function validate$DataFormat() {
        const fmts = gen.scopeValue("formats", {
          ref: self.formats,
          code: opts.code.formats
        });
        const fmt = gen.const("fmt", (0, codegen_1._)`${fmts}[${fCxt.schemaCode}]`);
        cxt.fail$data((0, codegen_1.or)((0, codegen_1._)`typeof ${fmt} != "object"`, (0, codegen_1._)`${fmt} instanceof RegExp`, (0, codegen_1._)`typeof ${fmt}.compare != "function"`, compareCode(fmt)));
      }
      function validateFormat() {
        const format = fCxt.schema;
        const fmtDef = self.formats[format];
        if (!fmtDef || fmtDef === true)
          return;
        if (typeof fmtDef != "object" || fmtDef instanceof RegExp || typeof fmtDef.compare != "function") {
          throw new Error(`"${keyword}": format "${format}" does not define "compare" function`);
        }
        const fmt = gen.scopeValue("formats", {
          key: format,
          ref: fmtDef,
          code: opts.code.formats ? (0, codegen_1._)`${opts.code.formats}${(0, codegen_1.getProperty)(format)}` : undefined
        });
        cxt.fail$data(compareCode(fmt));
      }
      function compareCode(fmt) {
        return (0, codegen_1._)`${fmt}.compare(${data}, ${schemaCode}) ${KWDs[keyword].fail} 0`;
      }
    },
    dependencies: ["format"]
  };
  var formatLimitPlugin = (ajv) => {
    ajv.addKeyword(exports.formatLimitDefinition);
    return ajv;
  };
  exports.default = formatLimitPlugin;
});

// node_modules/ajv-formats/dist/index.js
var require_dist = __commonJS((exports, module) => {
  Object.defineProperty(exports, "__esModule", { value: true });
  var formats_1 = require_formats();
  var limit_1 = require_limit();
  var codegen_1 = require_codegen();
  var fullName = new codegen_1.Name("fullFormats");
  var fastName = new codegen_1.Name("fastFormats");
  var formatsPlugin = (ajv, opts = { keywords: true }) => {
    if (Array.isArray(opts)) {
      addFormats(ajv, opts, formats_1.fullFormats, fullName);
      return ajv;
    }
    const [formats, exportName] = opts.mode === "fast" ? [formats_1.fastFormats, fastName] : [formats_1.fullFormats, fullName];
    const list = opts.formats || formats_1.formatNames;
    addFormats(ajv, list, formats, exportName);
    if (opts.keywords)
      (0, limit_1.default)(ajv);
    return ajv;
  };
  formatsPlugin.get = (name, mode = "full") => {
    const formats = mode === "fast" ? formats_1.fastFormats : formats_1.fullFormats;
    const f = formats[name];
    if (!f)
      throw new Error(`Unknown format "${name}"`);
    return f;
  };
  function addFormats(ajv, list, fs, exportName) {
    var _a;
    var _b;
    (_a = (_b = ajv.opts.code).formats) !== null && _a !== undefined || (_b.formats = (0, codegen_1._)`require("ajv-formats/dist/formats").${exportName}`);
    for (const f of list)
      ajv.addFormat(f, fs[f]);
  }
  module.exports = exports = formatsPlugin;
  Object.defineProperty(exports, "__esModule", { value: true });
  exports.default = formatsPlugin;
});

// src/core/paths.ts
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
function findRoot() {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0;i < 6; i++) {
    if (existsSync(path.join(dir, "schema", "component.schema.json")))
      return dir;
    dir = path.dirname(dir);
  }
  throw new Error("找不到工具包的 schema/ 目录");
}
var KIT_ROOT, SCHEMA_DIR, TEMPLATES_DIR;
var init_paths = __esm(() => {
  KIT_ROOT = process.env.DS_KIT_ROOT ?? findRoot();
  SCHEMA_DIR = path.join(KIT_ROOT, "schema");
  TEMPLATES_DIR = path.join(KIT_ROOT, "templates");
});

// src/core/schemas.ts
import { readFileSync, readdirSync } from "node:fs";
import path2 from "node:path";
function schemaIssues(kind, data, file) {
  const validate = ajv.getSchema(`octo-ds://${kind}`);
  if (!validate)
    return [{ code: "SCHEMA_INVALID", level: "error", file, path: "", message: `未知格式：${kind}` }];
  if (validate(data))
    return [];
  const byPath = new Map;
  for (const e of validate.errors ?? []) {
    const msg = e.keyword === "required" ? `缺少字段 ${e.params.missingProperty}` : e.keyword === "additionalProperties" ? `不认识的字段 ${e.params.additionalProperty}` : e.keyword === "const" ? `必须是 ${JSON.stringify(e.params.allowedValue)}` : e.keyword === "enum" ? `只能是 ${e.params.allowedValues.join(" / ")}` : e.keyword === "pattern" ? `格式不对（应匹配 ${e.params.pattern}）` : e.message ?? e.keyword;
    if (!byPath.has(e.instancePath) || e.keyword !== "oneOf")
      byPath.set(e.instancePath, msg);
  }
  return [...byPath].map(([p, message]) => ({ code: "SCHEMA_INVALID", level: "error", file, path: p, message }));
}
var import__2020, import_ajv_formats, FORMATS, ajv;
var init_schemas = __esm(() => {
  init_paths();
  import__2020 = __toESM(require_2020(), 1);
  import_ajv_formats = __toESM(require_dist(), 1);
  FORMATS = {
    "octo-design-system/1": "system",
    "octo-tokens/2": "tokens",
    "octo-component/1": "component",
    "octo-pattern/1": "pattern",
    "octo-guides/1": "guides",
    "octo-styles/1": "styles",
    "octo-index/1": "index",
    "octo-ds-draft/1": "draft",
    "octo-ds-pointer/1": "pointer",
    "octo-ds-release/1": "release",
    "octo-ds-bindings/1": "bindings",
    "octo-ds-registry/1": "registry",
    "octo-dsimport/1": "dsimport"
  };
  ajv = new import__2020.default({ allErrors: true, strict: false });
  import_ajv_formats.default(ajv);
  for (const f of readdirSync(SCHEMA_DIR).filter((f2) => f2.endsWith(".schema.json"))) {
    ajv.addSchema(JSON.parse(readFileSync(path2.join(SCHEMA_DIR, f), "utf8")));
  }
});

// src/core/css.ts
function cssClassesOf(css) {
  const out = new Set;
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const sel of clean.matchAll(/([^{}]+)\{/g)) {
    if (/^\s*@/.test(sel[1]))
      continue;
    for (const m of sel[1].matchAll(/\.((?:\\[0-9a-fA-F]{1,6}\s?|\\.|[A-Za-z0-9_-])+)/g))
      out.add(m[1].replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_x, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(.)/g, "$1"));
  }
  return out;
}
function fallbacksIn(value) {
  const out = [];
  for (const m of value.matchAll(/var\(\s*--([a-zA-Z0-9_-]+)\s*,/g)) {
    let depth = 1, i = m.index + m[0].length;
    const start = i;
    for (;i < value.length && depth > 0; i++)
      depth += value[i] === "(" ? 1 : value[i] === ")" ? -1 : 0;
    out.push({ name: m[1], fallback: value.slice(start, i - 1).trim() });
  }
  return out;
}
function literalIn(value) {
  const rest = withoutVars(value);
  const c = COLOR_FN.exec(rest) ?? COLOR_WORDS.exec(rest);
  if (c)
    return { kind: "color", match: c[0] };
  const u = [...rest.matchAll(UNIT)].find((m) => Number.parseFloat(m[0]) !== 0);
  if (u)
    return { kind: "size", match: u[0] };
  return;
}
var VAR, varsIn = (v) => [...v.matchAll(VAR)].map((m) => m[1]), classesOf = (selector) => new Set([...selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1])), classesInHtml = (html) => new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean).map(unescapeAttr))), unescapeAttr = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"), COLOR_WORDS, COLOR_FN, UNIT, withoutVars = (value) => {
  let out = "", i = 0;
  for (const m of value.matchAll(/var\(/g)) {
    if (m.index < i)
      continue;
    out += value.slice(i, m.index);
    let depth = 1, j = m.index + 4;
    for (;j < value.length && depth > 0; j++)
      depth += value[j] === "(" ? 1 : value[j] === ")" ? -1 : 0;
    i = j;
  }
  return out + value.slice(i);
};
var init_css = __esm(() => {
  VAR = /var\(--([a-zA-Z0-9-]+)\)/g;
  COLOR_WORDS = /(?<![\w-])(red|blue|green|black|white|gray|grey|yellow|orange|purple|pink|brown|navy|teal|cyan|magenta|silver|gold|maroon|olive|lime|aqua|fuchsia)(?![\w-])/i;
  COLOR_FN = /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(/i;
  UNIT = /(?<![\w-])-?\d*\.?\d+(px|rem|vh|vw|vmin|vmax|pt|pc|cm|mm|in)\b/gi;
});

// src/core/io.ts
import { existsSync as existsSync2, readFileSync as readFileSync2, readdirSync as readdirSync2, statSync } from "node:fs";
import path3 from "node:path";
function readJson(dir, rel, errors) {
  const p = path3.join(dir, rel);
  if (!existsSync2(p))
    return;
  try {
    return JSON.parse(readFileSync2(p, "utf8"));
  } catch (e) {
    errors.push({ code: "SCHEMA_INVALID", level: "error", file: rel, path: "", message: `不是合法 JSON：${e.message}` });
    return;
  }
}
function defs(dir, sub, file, errors) {
  const root = path3.join(dir, sub);
  if (!existsSync2(root))
    return [];
  return readdirSync2(root).filter((c) => statSync(path3.join(root, c)).isDirectory()).flatMap((cat) => readdirSync2(path3.join(root, cat)).filter((id) => existsSync2(path3.join(root, cat, id, file))).flatMap((id) => {
    const rel = `${sub}/${cat}/${id}/${file}`;
    const data = readJson(dir, rel, errors);
    return data ? [{ file: rel, data }] : [];
  }));
}
function loadSource(dir) {
  const parseErrors = [];
  const system = readJson(dir, "system.json", parseErrors);
  const guides = readJson(dir, "guides/index.json", parseErrors);
  const guideFiles = {};
  for (const d of guides?.docs ?? []) {
    const p = path3.join(dir, "guides", d.file);
    if (existsSync2(p))
      guideFiles[d.file] = readFileSync2(p, "utf8");
  }
  const vendoredCss = (system?.assets?.vendoredCss ?? []).map((f) => path3.join(dir, "assets", f)).filter((p) => existsSync2(p)).map((p) => readFileSync2(p, "utf8")).join(`
`);
  const vendoredClasses = cssClassesOf(vendoredCss);
  return {
    dir,
    system,
    tokens: readJson(dir, "tokens.json", parseErrors),
    styles: readJson(dir, "styles/base.json", parseErrors),
    guides,
    guideFiles,
    componentIndex: readJson(dir, "components/index.json", parseErrors),
    patternIndex: readJson(dir, "patterns/index.json", parseErrors),
    components: defs(dir, "components", "component.json", parseErrors),
    patterns: defs(dir, "patterns", "pattern.json", parseErrors),
    vendoredClasses,
    vendoredCss,
    parseErrors
  };
}
var init_io = __esm(() => {
  init_css();
});

// src/core/tokens.ts
function refsIn(v) {
  if (typeof v === "string")
    return refOf(v) ? [refOf(v)] : [];
  return Object.values(v).flatMap((x) => refOf(x) ? [refOf(x)] : []);
}
function resolve(tokens, name, seen = []) {
  const t = tokens[name];
  if (!t || seen.includes(name))
    return;
  const v = t.$value;
  if (typeof v === "string") {
    const r = refOf(v);
    return r ? resolve(tokens, r, [...seen, name]) : v;
  }
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const r = refOf(x);
    const val = r ? resolve(tokens, r, [...seen, name]) : x;
    if (val === undefined || typeof val !== "string")
      return;
    out[k] = val;
  }
  return out;
}
function cycles(tokens) {
  const found = [];
  const state = {};
  const visit = (n, path4) => {
    if (state[n] === 2 || !tokens[n])
      return;
    if (state[n] === 1) {
      found.push([...path4.slice(path4.indexOf(n)), n]);
      return;
    }
    state[n] = 1;
    for (const r of refsIn(tokens[n].$value))
      visit(r, [...path4, n]);
    state[n] = 2;
  };
  for (const n of Object.keys(tokens))
    visit(n, []);
  return found;
}
function textStylesOf(doc, group) {
  const typoGroups = new Set(doc.groups.filter((g) => g.category === "typography" && (!group || g.id === group)).map((g) => g.id));
  const all = doc.tokens;
  return Object.entries(all).filter(([n, t]) => typoGroups.has(t.group) && t.$type === "dimension" && !/line-height|leading/.test(n)).map(([n]) => {
    const sfx = /^font-size-(.+)$/.exec(n)?.[1] ?? n.replace(/^(text|font|fs)-/, "");
    const lineHeight = [`font-line-height-${sfx}`, `${n}-line-height`, `line-height-${sfx}`, `leading-${sfx}`].find((x) => all[x]);
    const fontWeight = [`${n}-font-weight`].find((x) => all[x]);
    return { name: n, ...lineHeight ? { lineHeight } : {}, ...fontWeight ? { fontWeight } : {} };
  });
}
function tokensCss(doc, themes = ["light"]) {
  const line = (name, v) => typeof v === "string" ? [`  --${name}: ${cssValue(v)[0]};`] : Object.entries(v).map(([k, x]) => `  --${name}-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}: ${String(x).replace(REF, "var(--$1)")};`);
  const root = Object.entries(doc.tokens).flatMap(([n, t]) => line(n, t.$value));
  const modes = themes.slice(1).map((theme) => {
    const body = Object.entries(doc.tokens).flatMap(([n, t]) => t.modes?.[theme] ? line(n, t.modes[theme]) : []);
    return body.length ? `[data-theme="${theme}"]{
${body.join(`
`)}
}
` : "";
  });
  return `:root{
${root.join(`
`)}
}
${modes.join("")}`;
}
var REF, refOf = (v) => typeof v === "string" ? REF.exec(v)?.[1] : undefined, cssValue = (v) => typeof v === "string" ? [v.replace(REF, "var(--$1)")] : [];
var init_tokens = __esm(() => {
  REF = /^\{([a-z][a-z0-9-]*)\}$/;
});

// src/core/tpl.ts
function parse(tpl) {
  const root = { children: [] };
  const stack = [root];
  let last = 0;
  TAG.lastIndex = 0;
  for (let m = TAG.exec(tpl);m; m = TAG.exec(tpl)) {
    const top = stack[stack.length - 1];
    if (m.index > last)
      top.children.push({ text: tpl.slice(last, m.index) });
    last = TAG.lastIndex;
    const [, raw, kind, name] = m;
    if (kind === "#" || kind === "^") {
      const node = { section: name, inverted: kind === "^", children: [] };
      top.children.push(node);
      stack.push(node);
      continue;
    }
    if (kind === "/") {
      const open = stack.pop();
      if (!open || open.section !== name)
        throw new TemplateError(`标签不配对：{{/${name}}}`);
      continue;
    }
    top.children.push({ name, raw: !!raw });
  }
  if (last < tpl.length)
    stack[stack.length - 1].children.push({ text: tpl.slice(last) });
  if (stack.length !== 1)
    throw new TemplateError(`区块没有关闭：{{#${stack[stack.length - 1].section}}}`);
  return root.children;
}
function lookup(ctx, name) {
  if (name === ".")
    return ctx[ctx.length - 1];
  const [head, ...rest] = name.split(".");
  for (let i = ctx.length - 1;i >= 0; i--) {
    const c = ctx[i];
    if (c && typeof c === "object" && head in c) {
      return rest.reduce((v, k) => v && typeof v === "object" ? v[k] : undefined, c[head]);
    }
  }
  return;
}
function renderNodes(nodes, ctx) {
  return nodes.map((n) => {
    if ("text" in n)
      return n.text;
    if ("section" in n) {
      const v2 = lookup(ctx, n.section);
      if (n.inverted)
        return isEmpty(v2) ? renderNodes(n.children, ctx) : "";
      if (isEmpty(v2))
        return "";
      if (Array.isArray(v2))
        return v2.map((item) => renderNodes(n.children, [...ctx, item])).join("");
      return renderNodes(n.children, typeof v2 === "object" ? [...ctx, v2] : ctx);
    }
    const v = lookup(ctx, n.name);
    if (v === undefined || v === null)
      return "";
    return n.raw ? String(v) : escapeHtml(v);
  }).join("");
}
function topLevelElements(html) {
  const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  let depth = 0;
  let count = 0;
  const re = /<\/?([a-zA-Z][\w-]*)([^>]*?)(\/?)>|([^<]+)/g;
  for (let m = re.exec(html);m; m = re.exec(html)) {
    if (m[4] !== undefined) {
      if (depth === 0 && m[4].trim())
        count++;
      continue;
    }
    const closing = m[0].startsWith("</");
    const tag = m[1].toLowerCase();
    if (closing) {
      if (!VOID.has(tag))
        depth--;
      continue;
    }
    if (depth === 0)
      count++;
    if (!(m[3] === "/" || VOID.has(tag)))
      depth++;
  }
  return count;
}
var TemplateError, TAG, escapeHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"), isEmpty = (v) => v === undefined || v === null || v === false || v === "" || Array.isArray(v) && v.length === 0, render = (tpl, data) => renderNodes(parse(tpl), [data]);
var init_tpl = __esm(() => {
  TemplateError = class TemplateError extends Error {
  };
  TAG = /\{\{(\{)?\s*([#^/]?)\s*([\w.-]+)\s*\}?\}\}/g;
});

// src/core/combos.ts
function merge(target, part) {
  for (const [k, v] of Object.entries(part ?? {})) {
    if (k.startsWith("_"))
      continue;
    if (v === null)
      delete target[k];
    else
      target[k] = v;
  }
  return target;
}
function expand(c) {
  const axes = [...c.props, { key: c.states.key, values: c.states.values }];
  let rows = [{ when: {}, labels: [] }];
  for (const axis of axes) {
    rows = rows.flatMap((r) => axis.values.map((v) => ({ when: { ...r.when, [axis.key]: v.value }, labels: [...r.labels, v.label] })));
  }
  return rows.filter((r) => !(c.exclude ?? []).some((e) => matches(r.when, e.when))).map((r) => {
    const state = r.when[c.states.key];
    const data = merge({}, c.data);
    for (const p of c.props)
      merge(data, c.propData[p.key]?.[r.when[p.key]]);
    merge(data, c.stateData[state]);
    for (const o of c.overrides ?? [])
      if (matches(r.when, o.when))
        merge(data, o.data);
    data.slot = Object.fromEntries((c.slots ?? []).map((s) => [s.key, s.default ?? ""]));
    if (c.collection) {
      const col = c.collection;
      const selectNow = (col.selectOn ?? []).includes(state) || data.selectTarget === true;
      const selected = selectNow ? col.stateTarget : col.selectedIndex;
      const stateCls = selectNow ? "" : data.stateClasses?.[state] ?? "";
      data[col.name] = col.items.map((it, i) => ({
        ...it,
        cls: [data.itemClass, i === selected ? data.selectedClass : "", i === col.stateTarget ? stateCls : ""].filter(Boolean).join(" ")
      }));
    }
    return { key: comboKey(c, r.when), when: r.when, labels: r.labels, data };
  });
}
var comboKey = (c, when) => [...c.props.map((p) => p.key), c.states.key].map((k) => `${k}=${when[k]}`).join("&"), matches = (when, cond) => Object.entries(cond).every(([k, v]) => when[k] === v), combos = (c) => expand(c).map((x) => ({ ...x, html: render(c.template, x.data) }));
var init_combos = __esm(() => {
  init_tpl();
});

// src/core/render.ts
function tagIdentities(html, ids) {
  if (!ids?.length)
    return html;
  return html.replace(/<([a-zA-Z][\w-]*)(\s[^>]*?)?(\/?)>/g, (m, tag, rest = "", self) => {
    if (/\sdata-pixso-node-id=/.test(rest))
      return m;
    const cls = /\sclass="([^"]*)"/.exec(rest)?.[1].split(/\s+/) ?? [];
    const hit = ids.find((x) => cls.includes(x.cls));
    if (!hit)
      return m;
    const owned = /\sdata-ds-component=/.test(rest);
    const add = hit.attrs.filter(([k]) => !owned || k.startsWith("data-pixso-"));
    if (!owned)
      return `<${tag}${add.map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join("")}${rest}${self}>`;
    return `<${tag}${rest.replace(/(\sdata-ds-component="[^"]*")/, (a) => a + add.map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join(""))}${self}>`;
  });
}
function rootAttributes(c, when) {
  const out = [["data-ds-component", c.id]];
  const p = c.design?.pixso;
  if (!p)
    return out;
  out.push(["data-pixso-file-key", p.fileKey], ["data-pixso-node-id", p.nodeId]);
  if (p.componentKey)
    out.push(["data-pixso-component-key", p.componentKey]);
  if (p.designName)
    out.push(["data-pixso-name", p.designName]);
  const variant = Object.entries(p.variantMap ?? {}).map(([axis, m]) => when[axis] !== undefined && m.values[when[axis]] !== undefined ? `${m.pixsoProp}=${m.values[when[axis]]}` : undefined).filter(Boolean);
  if (variant.length)
    out.push(["data-pixso-variant", variant.join(", ")]);
  return out;
}
function addRootAttributes(html, attrs) {
  return html.replace(/^(\s*<[a-zA-Z][\w-]*)([^>]*)>/, (_m, open, rest) => {
    const add = attrs.filter(([k]) => !new RegExp(`\\s${k}=`).test(rest)).map(([k, v]) => ` ${k}="${escapeHtml(v)}"`).join("");
    return `${open}${add}${rest}>`;
  });
}
function unframe(html, rootClass) {
  const chain = [];
  let cur = html.trim();
  for (;; ) {
    const m2 = OPEN.exec(cur);
    if (!m2 || VOID_TAGS.has(m2[1].toLowerCase()) || topLevelElements(cur) !== 1 || !cur.endsWith(`</${m2[1]}>`))
      break;
    const attrs = [...m2[2].matchAll(/([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)];
    if (attrs.some((a) => a[1] !== "class"))
      break;
    const classes = (attrs[0]?.[2] ?? attrs[0]?.[3] ?? "").split(/\s+/).filter(Boolean);
    if (classes.some((k2) => !k2.startsWith("pv-") && k2 !== rootClass))
      break;
    const inner = cur.slice(m2[0].length, cur.length - `</${m2[1]}>`.length).trim();
    if (!inner.startsWith("<") || topLevelElements(inner) !== 1)
      break;
    chain.push({ inner, classes });
    cur = inner;
  }
  let k = chain.map((x) => x.classes.some((c) => c.startsWith("pv-"))).lastIndexOf(true);
  if (k < 0)
    return html;
  while (k + 1 < chain.length && !chain[k + 1].classes.length)
    k++;
  const out = chain[k].inner;
  if (/^<[a-zA-Z][\w-]*[^>]*?\sclass\s*=\s*"[^"]*\bpv-/.test(OPEN.exec(out)?.[0] ?? ""))
    return html;
  const carried = [...new Set(chain.slice(0, k + 1).flatMap((x) => x.classes.filter((c) => !c.startsWith("pv-"))))];
  if (!carried.length)
    return out;
  const m = OPEN.exec(out);
  return /\sclass\s*=\s*"/.test(m[2]) ? out.replace(/^(<[a-zA-Z][\w-]*[^>]*?\sclass\s*=\s*")/, `$1${carried.join(" ")} `) : out.replace(/^<([a-zA-Z][\w-]*)/, `<$1 class="${carried.join(" ")}"`);
}
function renderCombo(c, when = {}, opts = {}) {
  const full = Object.fromEntries([
    ...c.props.map((p) => [p.key, when[p.key] ?? p.default]),
    [c.states.key, when[c.states.key] ?? c.states.default]
  ]);
  const key = comboKey(c, full);
  const x = expand(c).find((e) => e.key === key);
  if (!x)
    throw new Error(`组合 ${key} 不存在（可能被 exclude 排除）`);
  const data = { ...x.data, slot: { ...x.data.slot, ...opts.slots ?? {} } };
  let html = render(c.template, data);
  if (opts.unframe)
    html = unframe(html, rootClassOf(c));
  if (opts.attrs !== false)
    html = tagIdentities(addRootAttributes(html, rootAttributes(c, full)), opts.identities);
  return { ...x, data, html: c.styles.mode === "vendored" ? html : prefixClasses(html, opts.prefix, opts.keep) };
}
function rulesCss(rules, opts = {}) {
  const lines = [];
  for (const [i, r] of rules.entries()) {
    const body = r.declarations.map((d) => `${d.prop}:${d.value}`).join(";");
    lines.push(`${prefixSelector(r.selector, opts.prefix)}{${body}}`);
    const t = opts.twinOf ? opts.twinOf(i) : opts.pseudo ? ((sel) => sel ? { selector: sel, important: importantFor(r.selector, opts.pseudo, opts.important) } : undefined)(twinSelector(r.selector, opts.pseudo, opts.disabled)) : undefined;
    if (t)
      lines.push(`${prefixSelector(t.selector, opts.prefix)}{${r.declarations.map((d) => `${d.prop}:${d.value}${blocks(d.prop, t.important) ? " !important" : ""}`).join(";")}}`);
  }
  return lines.join(`
`) + `
`;
}
function twinSelector(sel, pseudo, disabled = ["disabled", "dis"]) {
  const notDisabled = `:where(${disabled.map((d) => `:not(.${d})`).join("")}:not([disabled]))`;
  const parts = splitList(sel).flatMap((part) => {
    for (const [cls, ps] of Object.entries(pseudo)) {
      const re = new RegExp(`\\.${cls.replace(/[-]/g, "\\-")}(?![\\w-])`);
      const m = re.exec(part);
      if (!m)
        continue;
      const start = Math.max(...[" ", ">", "+", "~"].map((c) => part.lastIndexOf(c, m.index))) + 1;
      const ends = [" ", ">", "+", "~"].map((c) => part.indexOf(c, m.index)).filter((i) => i >= 0);
      const end = ends.length ? Math.min(...ends) : part.length;
      const rest = part.slice(start, m.index) + part.slice(m.index + m[0].length, end);
      if (!/[\w\]*]/.test(rest.replace(/:[\w-]+(\([^)]*\))?/g, "")))
        continue;
      return [part.slice(0, m.index) + notDisabled + ps + part.slice(m.index + m[0].length)];
    }
    return [];
  });
  return parts.length ? parts.join(",") : undefined;
}
function interactionClasses(c, rules = c.styles.rules) {
  const combos2 = renderCombos(c, { attrs: false });
  const sk = c.states.key;
  const defaults = combos2.filter((x) => x.when[sk] === c.states.default);
  const inDefault = new Set(defaults.flatMap((x) => [...classesIn(x.html)]));
  const found = new Map;
  const blocked = new Map;
  const missing = [];
  for (const s of c.states.values) {
    const ps = s.interaction && PSEUDO[s.interaction];
    if (!ps)
      continue;
    let hit = false;
    for (const h of combos2.filter((x) => x.when[sk] === s.value)) {
      const d = defaults.find((x) => Object.entries(h.when).every(([k, v]) => k === sk || x.when[k] === v));
      if (!d)
        continue;
      const base = classesIn(d.html);
      const here = [];
      for (const cls of classesIn(h.html)) {
        if (base.has(cls) || inDefault.has(cls) || !modifierIn(rules, cls))
          continue;
        (found.get(cls) ?? found.set(cls, new Set).get(cls)).add(ps);
        here.push(cls);
        hit = true;
      }
      const [dt, ht] = [tagsIn(d.html), tagsIn(h.html)];
      if (here.length && dt.length === ht.length)
        ht.forEach((e, j) => {
          const cls = here.find((k) => e.classes.includes(k));
          if (!cls)
            return;
          for (const [prop, v] of dt[j].style)
            if (v && e.style.get(prop) !== v)
              (blocked.get(cls) ?? blocked.set(cls, new Set).get(cls)).add(prop);
        });
    }
    if (!hit)
      missing.push({ state: s.value, label: s.label });
  }
  const map = Object.fromEntries([...found].filter(([, v]) => v.size === 1).map(([k, v]) => [k, [...v][0]]));
  const important = Object.fromEntries([...blocked].filter(([k]) => map[k]).map(([k, v]) => [k, [...v]]));
  return { map, missing, important };
}
function baseTwins(base, components) {
  const users = components.filter((c) => c.styles.mode !== "vendored").map((c) => ({
    classes: new Set(renderCombos(c, { attrs: false }).flatMap((x) => [...classesIn(x.html)])),
    ...((r) => ({ map: r.map, important: r.important }))(interactionClasses(c, [...c.styles.rules, ...base]))
  }));
  const out = [];
  const twins = new Map;
  const conflicts = [];
  for (const [i, r] of base.entries()) {
    const named = [...r.selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]);
    const meaning = new Map;
    const important = new Set;
    for (const u of users)
      for (const cls of named) {
        const ps = u.map[cls];
        if (!ps || !named.filter((n) => n !== cls).every((n) => u.classes.has(n)))
          continue;
        (meaning.get(cls) ?? meaning.set(cls, new Set).get(cls)).add(ps);
        for (const p of u.important[cls] ?? [])
          important.add(p);
      }
    const pseudo = {};
    for (const [cls, v] of meaning) {
      if (v.size > 1)
        conflicts.push({ selector: r.selector, cls });
      else
        pseudo[cls] = [...v][0];
    }
    const twin = Object.keys(pseudo).length ? twinSelector(r.selector, pseudo) : undefined;
    if (twin) {
      out.push({ ...r, selector: twin });
      twins.set(i, { selector: twin, important: [...important] });
    }
  }
  return { twins, rules: out, conflicts };
}
var identitiesOf = (components) => components.flatMap((c) => {
  const ic = c.design?.pixso?.identityClass;
  return ic ? [{ id: c.id, cls: ic, attrs: rootAttributes(c, {}) }] : [];
}), unescapeAttr2 = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"), prefixClasses = (html, prefix, keep) => prefix ? html.replace(/class="([^"]*)"/g, (_m, v) => `class="${v.split(/\s+/).filter(Boolean).map((c) => keep?.has(unescapeAttr2(c)) ? c : `${prefix}-${c}`).join(" ")}"`) : html, VOID_TAGS, OPEN, rootClassOf = (c) => /^\.([A-Za-z_][\w-]*)$/.exec(c.styles?.rules?.[0]?.selector.trim() ?? "")?.[1], renderCombos = (c, opts = {}) => expand(c).map((x) => renderCombo(c, x.when, opts)), prefixSelector = (sel, prefix) => prefix ? sel.replace(/\.([A-Za-z_][\w-]*)/g, `.${prefix}-$1`) : sel, keyframesCss = (kf) => (kf ?? []).map((k) => `@keyframes ${k.name}{${k.frames.map((f) => `${f.at}{${f.declarations.map((d) => `${d.prop}:${d.value}`).join(";")}}`).join("")}}`).join(`
`), blocks = (prop, important) => !!important?.some((p) => p === prop || p.startsWith(`${prop}-`) || prop.startsWith(`${p}-`)), importantFor = (sel, pseudo, important) => [...sel.matchAll(/\.([A-Za-z_][\w-]*)/g)].flatMap((m) => pseudo[m[1]] && important?.[m[1]] || []), splitList = (sel) => {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of sel) {
    if (ch === "(" || ch === "[")
      depth++;
    if (ch === ")" || ch === "]")
      depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  return [...out, cur.trim()].filter(Boolean);
}, PSEUDO, classesIn = (html) => new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean))), modifierIn = (rules, cls) => {
  const re = new RegExp(`[\\w\\])-]\\.${cls.replace(/[-]/g, "\\-")}(?![\\w-])|\\.${cls.replace(/[-]/g, "\\-")}(?=[.\\[:])`);
  return rules.some((r) => re.test(r.selector));
}, tagsIn = (html) => [...html.matchAll(/<([a-zA-Z][\w-]*)((?:[^>"]|"[^"]*")*)>/g)].map((m) => ({
  classes: (/\sclass="([^"]*)"/.exec(m[2])?.[1] ?? "").split(/\s+/).filter(Boolean),
  style: new Map((/\sstyle="([^"]*)"/.exec(m[2])?.[1] ?? "").split(";").map((d) => d.split(":")).filter((d) => d.length > 1).map(([p, ...v]) => [p.trim(), v.join(":").trim()]))
}));
var init_render = __esm(() => {
  init_combos();
  init_tpl();
  VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  OPEN = /^<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*>/;
  PSEUDO = { hover: ":hover", active: ":active", focus: ":focus-visible" };
});

// src/core/validate.ts
function fallbackLiteral(value, ctx) {
  for (const f of fallbacksIn(value)) {
    if (ctx.tokens[f.name] || ctx.localVars.has(f.name))
      continue;
    const lit = literalIn(f.fallback);
    if (lit)
      return { ...lit, match: `${lit.match}（--${f.name} 没有定义，实际用的是这个兜底值）` };
  }
  return;
}
function styleIssues(rules, file, base, ctx) {
  const out = [];
  const balanced = (x) => {
    let a = 0, b = 0;
    for (const ch of x) {
      a += ch === "(" ? 1 : ch === ")" ? -1 : 0;
      b += ch === "[" ? 1 : ch === "]" ? -1 : 0;
      if (a < 0 || b < 0)
        return false;
    }
    return a === 0 && b === 0;
  };
  rules.forEach((r, i) => {
    if (!balanced(r.selector) || /[{}]/.test(r.selector))
      out.push(issue("STYLE_SYNTAX", "error", file, `${base}/${i}/selector`, `选择器「${r.selector}」括号不配对，浏览器会丢掉这条和后面的样式`));
    r.declarations.forEach((d, j) => {
      if (/[{}]/.test(d.value) || !balanced(d.value))
        out.push(issue("STYLE_SYNTAX", "error", file, `${base}/${i}/declarations/${j}/value`, `「${r.selector} { ${d.prop} }」的值括号不配对，浏览器会丢掉这条和后面的样式`));
    });
  });
  rules.forEach((r, i) => r.declarations.forEach((d, j) => {
    const p = `${base}/${i}/declarations/${j}/value`;
    const lit = literalIn(d.value) ?? fallbackLiteral(d.value, ctx);
    if (lit?.kind === "color")
      out.push(issue("PARADIGM_LITERAL_COLOR", "error", file, p, `写死了颜色 ${lit.match}（${r.selector} { ${d.prop} }）`, "改用颜色 Token，可按值查找最接近的语义 Token"));
    for (const name of varsIn(d.value)) {
      if (name.startsWith("tw-"))
        continue;
      const t = ctx.tokens[name];
      if (!t && ctx.localVars.has(name))
        continue;
      if (!t)
        out.push(issue("REF_TOKEN_MISSING", "error", file, p, `引用了不存在的 Token --${name}（${r.selector}）`));
      else if (t.tier === "primitive")
        out.push(issue("TOKEN_TIER", "warning", file, p, `直接引用了原始值 Token --${name}`, "组件应引用语义或组件层 Token"));
    }
    for (const rule of ctx.system?.domainRules ?? []) {
      if (rule.scope === "agent" || rule.check?.kind !== "forbidValue")
        continue;
      if (rule.check.props && !rule.check.props.includes(d.prop))
        continue;
      if (new RegExp(rule.check.pattern).test(d.value))
        out.push(issue("PARADIGM_DOMAIN_RULE", rule.level ?? "error", file, p, `违反领域规则「${rule.text}」`));
    }
  }));
  return out;
}
function htmlStyleIssues(html, file, p, ctx, seen = new Set) {
  const out = [];
  for (const m of html.matchAll(/\sstyle="([^"]*)"/g)) {
    const v = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    if (seen.has(v))
      continue;
    seen.add(v);
    const lit = literalIn(v) ?? fallbackLiteral(v, ctx);
    if (lit?.kind === "color")
      out.push(issue("PARADIGM_LITERAL_COLOR", "error", file, p, `行内样式写死了颜色 ${lit.match}`, "行内样式里的颜色也只能用 Token"));
    for (const name of varsIn(v))
      if (!ctx.tokens[name] && !ctx.localVars.has(name) && !name.startsWith("tw-"))
        out.push(issue("REF_TOKEN_MISSING", "error", file, p, `行内样式引用了不存在的 Token --${name}`));
  }
  return out;
}
function unsafeHtmlIssues(html, file, p) {
  const text = html.replace(/&#(x?)([0-9a-f]+);?/gi, (_, x, n) => String.fromCharCode(parseInt(n, x ? 16 : 10))).replace(/&colon;/gi, ":");
  return UNSAFE.filter((u) => u.re.test(text)).map((u) => issue("UNSAFE_HTML", "error", file, p, `含有可执行或不安全的内容：${u.what}`, "组件模板和页面骨架只能是静态的 HTML 和样式；交互效果用状态类表达，不能写脚本"));
}
function inlineStyleIssues(value, file, p, ctx) {
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([k, v]) => inlineStyleIssues(v, file, `${p}/${k}`, ctx));
  if (typeof value !== "string" || !p.endsWith("/style"))
    return [];
  const lit = typeof value === "string" ? literalIn(value) ?? fallbackLiteral(value, ctx) : undefined;
  if (lit?.kind !== "color")
    return [];
  return [issue("PARADIGM_LITERAL_COLOR", "error", file, p, `行内样式写死了颜色 ${lit.match}`, "行内样式里的颜色也只能用 Token")];
}
function pageStyleIssues(rules) {
  return rules.flatMap((r, i) => {
    if (!splitList(r.selector).some((s) => PAGE_SEL.test(s.trim())))
      return [];
    const props = r.declarations.filter((d) => PAGE_PROP.test(d.prop) && !/^0(px)?$/.test(d.value.trim())).map((d) => d.prop);
    return props.length ? [issue("STYLE_PAGE_LEVEL", "warning", "styles/base.json", `/rules/${i}/selector`, `公共样式「${r.selector}」给整个页面设了 ${props.join("、")}：会作用到每个预览格和 Agent 生成的页面`, "如果来自源规范的展示页 / 文档站外壳，在转化时排除；确属规范的页面底色可以保留")] : [];
  });
}
function validateComponent(c, file, ctx) {
  const out = schemaIssues("component", c, file);
  if (out.length)
    return finish(out);
  const axisKeys = new Set([...c.props.map((p) => p.key), c.states.key]);
  c.props.forEach((p, i) => {
    const values = p.values.map((v) => v.value);
    if (new Set(values).size !== values.length)
      out.push(issue("ID_DUPLICATE", "error", file, `/props/${i}/values`, `「${p.label}」的取值有重复`));
    if (!values.includes(p.default))
      out.push(issue("REF_PROP_VALUE", "error", file, `/props/${i}/default`, `「${p.label}」的默认值 ${p.default} 不在取值里`));
    for (const v of values)
      if (!c.propData[p.key]?.[v])
        out.push(issue("PARADIGM_DATA_MISSING", "error", file, `/propData/${p.key}/${v}`, `${p.label}=${v} 缺少 propData`));
  });
  const states = c.states.values.map((s) => s.value);
  if (!states.includes(c.states.default))
    out.push(issue("REF_PROP_VALUE", "error", file, "/states/default", `默认状态 ${c.states.default} 不在状态里`));
  for (const s of states)
    if (!c.stateData[s])
      out.push(issue("PARADIGM_DATA_MISSING", "error", file, `/stateData/${s}`, `状态 ${s} 缺少 stateData`));
  const interactive = states.length > 1;
  for (const need of ["default", "hover", "disabled"])
    if (interactive && !states.includes(need))
      out.push(issue("PARADIGM_STATES", "error", file, "/states/values", `交互组件缺少状态 ${need}`, "至少要有默认、悬停、禁用"));
  const valuesOf = (k) => k === c.states.key ? states : c.props.find((p) => p.key === k)?.values.map((v) => v.value) ?? [];
  [...(c.overrides ?? []).map((o, i) => ({ when: o.when, p: `/overrides/${i}/when` })), ...(c.exclude ?? []).map((e, i) => ({ when: e.when, p: `/exclude/${i}/when` }))].forEach(({ when, p }) => {
    for (const [k, v] of Object.entries(when)) {
      if (!axisKeys.has(k))
        out.push(issue("REF_PROP_VALUE", "error", file, `${p}/${k}`, `条件里的维度 ${k} 不存在`));
      else if (!valuesOf(k).includes(v))
        out.push(issue("REF_PROP_VALUE", "error", file, `${p}/${k}`, `条件里的取值 ${k}=${v} 不存在`));
    }
  });
  if (!c.docs.summary.trim())
    out.push(issue("PARADIGM_DOCS", "error", file, "/docs/summary", "缺少用途说明 docs.summary"));
  if (!c.docs.use.length)
    out.push(issue("PARADIGM_DOCS", "error", file, "/docs/use", "缺少使用规则 docs.use"));
  out.push(...styleIssues(c.styles.rules, file, "/styles/rules", ctx));
  for (const [k, v] of [["data", c.data], ["propData", c.propData], ["stateData", c.stateData]])
    out.push(...inlineStyleIssues(v, file, `/${k}`, ctx));
  (c.overrides ?? []).forEach((o, i) => out.push(...inlineStyleIssues(o.data, file, `/overrides/${i}/data`, ctx)));
  (c.styles.overrides ?? []).forEach((o, i) => {
    for (const name of varsIn(o.value))
      if (!ctx.tokens[name])
        out.push(issue("REF_TOKEN_MISSING", "error", file, `/styles/overrides/${i}/value`, `引用了不存在的 Token --${name}`));
  });
  let rendered = [];
  try {
    rendered = combos(c);
  } catch (e) {
    if (e instanceof TemplateError)
      out.push(issue("RENDER_TEMPLATE", "error", file, "/template", `模板语法错误：${e.message}`));
    else
      throw e;
    return finish(out);
  }
  const own = new Set(c.styles.rules.flatMap((r) => [...classesOf(r.selector)]));
  const ic = c.design?.pixso?.identityClass;
  if (ic) {
    const missing = rendered.filter((x) => !rootClassesOf(x.html).includes(ic)).map((x) => x.key);
    if (missing.length)
      out.push(issue("PIXSO_IDENTITY", "error", file, "/design/pixso/identityClass", `识别类 ${ic} 不在这些组合的根元素上：${missing.slice(0, 5).join("、")}${missing.length > 5 ? " 等" : ""}`, "识别类必须出现在每个组合的根元素上"));
  }
  const reportedClass = new Set;
  const seenStyles = new Set;
  const unsafe = new Set;
  for (const x of rendered) {
    for (const i of unsafeHtmlIssues(x.html, file, "/template"))
      if (!unsafe.has(i.message)) {
        unsafe.add(i.message);
        out.push({ ...i, message: `组合 ${x.key} ${i.message}` });
      }
    out.push(...htmlStyleIssues(x.html, file, "/template", ctx, seenStyles));
    const n = topLevelElements(x.html);
    if (n !== 1)
      out.push(issue("RENDER_TEMPLATE", "error", file, "/template", `组合 ${x.key} 渲染出 ${n} 个根元素，必须恰好 1 个`));
    for (const cls of classesInHtml(x.html)) {
      if (reportedClass.has(cls))
        continue;
      const defined = own.has(cls) || ctx.baseClasses.has(cls) || c.styles.mode === "vendored" && ctx.vendoredClasses.has(cls);
      if (!own.has(cls) && ctx.ownedByOthers.has(cls) && !ctx.baseClasses.has(cls)) {
        out.push(issue("PARADIGM_CLASS_BORROWED", "error", file, "/template", `组合 ${x.key} 借用了组件 ${ctx.ownedByOthers.get(cls)} 的类 ${cls}`));
        reportedClass.add(cls);
      } else if (!defined) {
        out.push(issue("PARADIGM_CLASS_UNDEFINED", "error", file, "/template", `组合 ${x.key} 用了没有样式定义的类 ${cls}`, "在本组件 styles.rules 里补样式，或改用基础样式里的类"));
        reportedClass.add(cls);
      }
    }
    for (const rule of ctx.system?.domainRules ?? []) {
      if (rule.scope === "agent" || rule.check?.kind !== "forbidClass")
        continue;
      const hit = rule.check.classes.filter((k) => classesInHtml(x.html).has(k));
      if (hit.length)
        out.push(issue("PARADIGM_DOMAIN_RULE", rule.level ?? "error", file, "/template", `组合 ${x.key} 违反领域规则「${rule.text}」（${hit.join(", ")}）`));
    }
  }
  const byHtml = new Map;
  for (const x of rendered)
    byHtml.set(x.html, [...byHtml.get(x.html) ?? [], x.key]);
  for (const keys of byHtml.values()) {
    const propParts = new Set(keys.map((k) => k.split("&").slice(0, c.props.length).join("&")));
    if (propParts.size > 1)
      out.push(issue("COMBO_DUPLICATE", "warning", file, "/propData", `不同变体渲染结果完全相同：${keys.join("、")}`));
  }
  if (c.styles.mode !== "vendored" && !(ctx.system?.styleMode === "vendored"))
    for (const m of interactionClasses(c, [...c.styles.rules, ...ctx.baseRules ?? []]).missing)
      out.push(issue("INTERACTION_NO_CLASS", "warning", file, "/states", `「${m.label}」状态没有用状态类表达（只改了行内样式，或和默认一样），生成的页面上鼠标操作时不会有这个效果`, "把这个状态和默认的差异写成状态类（如 .xxx.hover），构建会自动生成真实的 :hover / :active"));
  const waived = new Map((c.waivers ?? []).map((w) => [w.code, w.why]));
  return finish(dedupe(out).map((i) => i.level === "error" && i.code !== "UNSAFE_HTML" && waived.has(i.code) ? { ...i, level: "warning", message: `${i.message}（已豁免：${waived.get(i.code)}）` } : i));
}
function identityIssues(src) {
  const out = [];
  const owners = new Map;
  for (const { file, data: c } of src.components) {
    const ic = c.design?.pixso?.identityClass;
    if (!ic)
      continue;
    if (owners.has(ic)) {
      out.push(issue("PIXSO_IDENTITY", "error", file, "/design/pixso/identityClass", `识别类 ${ic} 已被组件 ${owners.get(ic)} 使用`));
      continue;
    }
    owners.set(ic, c.id);
    const where = [];
    for (const { data: o } of src.components) {
      if (o.id === c.id)
        continue;
      try {
        if (combos(o).some((x) => classesInHtml(x.html).has(ic)))
          where.push(o.name);
      } catch {}
    }
    for (const { data: p } of src.patterns) {
      let hit = false;
      walk(p.layout, "", (n) => {
        if ("html" in n && classesInHtml(n.html).has(ic))
          hit = true;
      });
      if (hit)
        where.push(`骨架「${p.name}」`);
    }
    if (where.length)
      out.push(issue("PIXSO_IDENTITY", "warning", file, "/design/pixso/identityClass", `识别类 ${ic} 还出现在：${where.join("、")}；这些位置的元素会自动带上 ${c.name} 的关联属性，导入 Pixso 时还原成 ${c.name}`, "确认这些位置确实是这个组件；不是的话换一个更专属的识别类"));
  }
  return out;
}
function walk(n, p, fn) {
  fn(n, p);
  if ("children" in n)
    (n.children ?? []).forEach((ch, i) => walk(ch, `${p}/children/${i}`, fn));
  if ("repeat" in n)
    walk(n.node, `${p}/node`, fn);
}
function validatePattern(pt, file, ctx) {
  const out = schemaIssues("pattern", pt, file);
  if (out.length)
    return finish(out);
  const own = new Set((pt.styles?.rules ?? []).flatMap((r) => [...classesOf(r.selector)]));
  const regions = new Set;
  const vendoredSystem = ctx.system?.styleMode === "vendored";
  const defined = (cls) => own.has(cls) || ctx.baseClasses.has(cls) || vendoredSystem && ctx.vendoredClasses.has(cls);
  walk(pt.layout, "/layout", (n, p) => {
    if ("region" in n) {
      if (regions.has(n.region))
        out.push(issue("ID_DUPLICATE", "error", file, `${p}/region`, `区域 ${n.region} 重复`));
      regions.add(n.region);
      for (const cls of (n.class ?? "").split(/\s+/).filter(Boolean))
        if (!defined(cls))
          out.push(issue("PARADIGM_CLASS_UNDEFINED", "error", file, `${p}/class`, `区域 ${n.region} 用了没有样式定义的类 ${cls}`));
    }
    if ("text" in n) {
      for (const cls of (n.class ?? "").split(/\s+/).filter(Boolean))
        if (!defined(cls))
          out.push(issue("PARADIGM_CLASS_UNDEFINED", "error", file, `${p}/class`, `文字节点用了没有样式定义的类 ${cls}`));
    }
    if ("component" in n) {
      const comp = ctx.componentIds?.get(n.component);
      if (!comp) {
        out.push(issue("REF_COMPONENT_MISSING", "error", file, `${p}/component`, `引用的组件 ${n.component} 不存在`));
        return;
      }
      if (comp.status === "deprecated")
        out.push(issue("COMPONENT_DEPRECATED_USED", "warning", file, `${p}/component`, `组件 ${n.component} 已停用，骨架里请换成其他组件`));
      for (const [k, v] of Object.entries(n.props ?? {})) {
        const axis = comp.props.find((a) => a.key === k);
        if (!axis)
          out.push(issue("REF_PROP_VALUE", "error", file, `${p}/props/${k}`, `组件 ${n.component} 没有维度 ${k}`));
        else if (!axis.values.some((x) => x.value === v))
          out.push(issue("REF_PROP_VALUE", "error", file, `${p}/props/${k}`, `组件 ${n.component} 的 ${k} 没有取值 ${v}`));
      }
      if (n.state && !comp.states.values.some((s) => s.value === n.state))
        out.push(issue("REF_PROP_VALUE", "error", file, `${p}/state`, `组件 ${n.component} 没有状态 ${n.state}`));
    }
    if ("html" in n)
      out.push(...unsafeHtmlIssues(n.html, file, `${p}/html`));
    if ("text" in n)
      out.push(...unsafeHtmlIssues(n.text, file, `${p}/text`));
    if ("component" in n && n.slots)
      out.push(...unsafeHtmlIssues(JSON.stringify(n.slots).replace(/\\"/g, '"'), file, `${p}/slots`));
    if ("html" in n)
      out.push(...htmlStyleIssues(n.html, file, `${p}/html`, ctx).map((i) => vendoredSystem && (i.code.startsWith("PARADIGM_LITERAL") || i.code === "REF_TOKEN_MISSING") ? { ...i, level: "warning", hint: "源页面原样带来的，和源规范显示一致；需要时在源规范里修正" } : i));
    if ("html" in n)
      for (const cls of classesInHtml(n.html)) {
        if (ctx.ownedByOthers.has(cls) && !own.has(cls))
          out.push(issue("PARADIGM_CLASS_BORROWED", "error", file, `${p}/html`, `原始 HTML 用了组件 ${ctx.ownedByOthers.get(cls)} 的类 ${cls}，请改为组件节点`));
        else if (!defined(cls))
          out.push(issue("PARADIGM_CLASS_UNDEFINED", "error", file, `${p}/html`, `原始 HTML 用了没有样式定义的类 ${cls}`));
      }
  });
  if (!regions.has(pt.contentArea))
    out.push(issue("REF_PROP_VALUE", "error", file, "/contentArea", `内容区 ${pt.contentArea} 不是骨架里的区域`));
  out.push(...styleIssues(pt.styles?.rules ?? [], file, "/styles/rules", ctx));
  return finish(out);
}
function tokenIssues(src) {
  const out = [];
  const t = src.tokens?.tokens ?? {};
  const groups = new Set((src.tokens?.groups ?? []).map((g) => g.id));
  const themes = new Set(src.system?.themes ?? []);
  for (const [name, tok] of Object.entries(t)) {
    const p = `/tokens/${name}`;
    if (!groups.has(tok.group))
      out.push(issue("SCHEMA_INVALID", "error", "tokens.json", `${p}/group`, `分组 ${tok.group} 不在 groups 里`));
    for (const r of refsIn(tok.$value)) {
      if (!t[r]) {
        out.push(issue("REF_TOKEN_MISSING", "error", "tokens.json", `${p}/$value`, `${name} 引用了不存在的 Token ${r}`));
        continue;
      }
      if (tok.$type !== "typography" && t[r].$type !== tok.$type)
        out.push(issue("REF_TYPE", "error", "tokens.json", `${p}/$value`, `${name}（${tok.$type}）引用了类型不同的 ${r}（${t[r].$type}）`));
      if (tok.tier === "primitive")
        out.push(issue("TOKEN_TIER", "warning", "tokens.json", `${p}/$value`, `原始值层 Token ${name} 不应引用其他 Token`));
    }
    for (const m of Object.keys(tok.modes ?? {}))
      if (themes.size && !themes.has(m))
        out.push(issue("SCHEMA_INVALID", "error", "tokens.json", `${p}/modes/${m}`, `主题 ${m} 不在 system.themes 里`));
  }
  for (const c of cycles(t))
    out.push(issue("REF_CYCLE", "error", "tokens.json", `/tokens/${c[0]}`, `Token 循环引用：${c.join(" → ")}`));
  if (src.tokens) {
    const styles = textStylesOf(src.tokens);
    const noLh = styles.filter((s) => !s.lineHeight).map((s) => s.name);
    if (styles.length && noLh.length)
      out.push(issue("TYPOGRAPHY_INCOMPLETE", "warning", "tokens.json", "/tokens", `${noLh.length} 个字号没有配对的行高：${noLh.slice(0, 6).join("、")}${noLh.length > 6 ? " 等" : ""}`, "按 font-line-height-<字号后缀> 补行高 Token；源规范没写行高的，在转化报告里记为源规范问题"));
    if (styles.length && !Object.values(t).some((x) => x.$type === "fontFamily"))
      out.push(issue("TYPOGRAPHY_INCOMPLETE", "warning", "tokens.json", "/tokens", "没有字体家族 Token（fontFamily）", "补一个 font-family-* Token；源规范没写字体的，在转化报告里记为源规范问题"));
  }
  const aliases = src.tokens?.aliases ?? {};
  for (const [old, a] of Object.entries(aliases)) {
    if (t[old])
      out.push(issue("ALIAS_CONFLICT", "error", "tokens.json", `/aliases/${old}`, `旧名 ${old} 又被用作 Token 名`, "换一个名字，或等旧名到期（删掉 aliases 里这一项）后再用"));
    let to = a.to;
    for (let i = 0;i < 10 && !t[to] && aliases[to]; i++)
      to = aliases[to].to;
    if (!t[to])
      out.push(issue("ALIAS_TARGET_MISSING", "error", "tokens.json", `/aliases/${old}`, `旧名 ${old} 指向的 ${a.to} 不存在`));
  }
  return out;
}
function textIssues(file, p, text, tokens) {
  const literal = new Map;
  for (const name of Object.keys(tokens)) {
    const v = resolve(tokens, name);
    if (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) && tokens[name].tier !== "primitive" && !literal.has(v.toLowerCase()))
      literal.set(v.toLowerCase(), name);
  }
  const body = text.replace(/```[\s\S]*?```/g, "");
  return [...new Set(body.match(/#[0-9A-Fa-f]{6}\b/g) ?? [])].flatMap((hex) => literal.has(hex.toLowerCase()) ? [issue("TEXT_LITERAL_EQUALS_TOKEN", "warning", file, p, `文字里的 ${hex} 等于 Token ${literal.get(hex.toLowerCase())}`, `改为 {${literal.get(hex.toLowerCase())}}，改 Token 时文字会跟着变`)] : []);
}
function contextOf(src, exceptComponent) {
  const roots = new Map;
  for (const { data } of src.components) {
    if (data.id === exceptComponent)
      continue;
    for (const r of data.styles?.rules ?? []) {
      const first = /^\.([A-Za-z_][\w-]*)/.exec(r.selector.trim())?.[1];
      if (first && !roots.has(first))
        roots.set(first, data.id);
    }
  }
  return {
    tokens: src.tokens?.tokens ?? {},
    baseClasses: new Set((src.styles?.rules ?? []).flatMap((r) => [...classesOf(r.selector)])),
    ownedByOthers: roots,
    vendoredClasses: src.vendoredClasses,
    localVars: new Set([...src.styles?.rules ?? [], ...src.components.flatMap((c) => c.data.styles?.rules ?? []), ...src.patterns.flatMap((p) => p.data.styles?.rules ?? [])].flatMap((r) => (r.declarations ?? []).filter((d) => d.prop.startsWith("--")).map((d) => d.prop.slice(2))).concat([...(src.vendoredCss ?? "").matchAll(/(?:^|[{;\s])--([\w-]+)\s*:/g)].map((m) => m[1]))),
    system: src.system,
    componentIds: new Map(src.components.map((c) => [c.data.id, c.data])),
    baseRules: src.styles?.rules ?? []
  };
}
function validateSource(srcOrDir) {
  const src = typeof srcOrDir === "string" ? loadSource(srcOrDir) : srcOrDir;
  const out = [...src.parseErrors];
  const need = [[src.system, "system", "system.json"], [src.tokens, "tokens", "tokens.json"], [src.styles, "styles", "styles/base.json"]];
  for (const [data, kind, file] of need) {
    if (!data)
      out.push(issue("SCHEMA_INVALID", "error", file, "", `缺少 ${file}`));
    else
      out.push(...schemaIssues(kind, data, file));
  }
  if (src.guides)
    out.push(...schemaIssues("guides", src.guides, "guides/index.json"));
  for (const [data, file] of [[src.componentIndex, "components/index.json"], [src.patternIndex, "patterns/index.json"]])
    if (data)
      out.push(...schemaIssues("index", data, file));
  if (out.some((i) => i.level === "error" && ["system.json", "tokens.json"].includes(i.file)))
    return finish(out);
  out.push(...tokenIssues(src));
  out.push(...identityIssues(src));
  const ctx = contextOf(src);
  out.push(...styleIssues(src.styles?.rules ?? [], "styles/base.json", "/rules", ctx));
  out.push(...pageStyleIssues(src.styles?.rules ?? []));
  const uids = new Map;
  const seeUid = (uid, where) => {
    if (uids.has(uid))
      out.push(issue("ID_DUPLICATE", "error", where, "/uid", `uid ${uid} 和 ${uids.get(uid)} 重复`));
    uids.set(uid, where);
  };
  for (const [n, t] of Object.entries(src.tokens?.tokens ?? {}))
    seeUid(t.uid, `tokens.json#${n}`);
  const ids = new Map;
  for (const { file, data } of [...src.components, ...src.patterns]) {
    if (data.uid)
      seeUid(data.uid, file);
    const [, cat, dirId] = file.split("/");
    if (data.id && data.id !== dirId)
      out.push(issue("ID_FORMAT", "error", file, "/id", `id ${data.id} 和目录名 ${dirId} 不一致`));
    if (data.category && data.category !== cat)
      out.push(issue("ID_FORMAT", "error", file, "/category", `category ${data.category} 和分类目录 ${cat} 不一致`));
    const kind = file.startsWith("components/") ? "c" : "p";
    if (ids.has(`${kind}:${data.id}`))
      out.push(issue("ID_DUPLICATE", "error", file, "/id", `id ${data.id} 和 ${ids.get(`${kind}:${data.id}`)} 重复`));
    ids.set(`${kind}:${data.id}`, file);
  }
  const indexCheck = (idx, list, file) => {
    const listed = new Set((idx?.categories ?? []).flatMap((c) => c.items));
    const present = new Set(list.map((x) => x.data.id));
    for (const id of listed)
      if (!present.has(id))
        out.push(issue("INDEX_MISMATCH", "error", file, "/categories", `索引里的 ${id} 没有定义文件`));
    for (const id of present)
      if (!listed.has(id))
        out.push(issue("INDEX_MISMATCH", "error", file, "/categories", `${id} 有定义文件但不在索引里`));
  };
  if (src.components.length || src.componentIndex)
    indexCheck(src.componentIndex, src.components, "components/index.json");
  if (src.patterns.length || src.patternIndex)
    indexCheck(src.patternIndex, src.patterns, "patterns/index.json");
  for (const { file, data } of src.components) {
    const r = validateComponent(data, file, contextOf(src, data.id));
    out.push(...r.errors, ...r.warnings);
  }
  for (const { file, data } of src.patterns) {
    const r = validatePattern(data, file, ctx);
    out.push(...r.errors, ...r.warnings);
  }
  for (const d of src.guides?.docs ?? []) {
    if (!(d.file in src.guideFiles))
      out.push(issue("INDEX_MISMATCH", "error", "guides/index.json", "/docs", `文字规范 ${d.file} 不存在`));
    else
      out.push(...textIssues(`guides/${d.file}`, "", src.guideFiles[d.file], ctx.tokens));
  }
  for (const [k, v] of Object.entries(src.system?.texts ?? {}))
    if (typeof v === "string")
      out.push(...textIssues("system.json", `/texts/${k}`, v, ctx.tokens));
  return finish(dedupe(out));
}
var issue = (code, level, file, path4, message, hint) => ({ code, level, file, path: path4, message, ...hint ? { hint } : {} }), finish = (all) => {
  const errors = all.filter((i) => i.level === "error");
  const warnings = all.filter((i) => i.level === "warning");
  return { ok: errors.length === 0, errors, warnings };
}, UNSAFE, PAGE_SEL, PAGE_PROP, rootClassesOf = (html) => (/^\s*<[a-zA-Z][\w-]*[^>]*?\sclass="([^"]*)"/.exec(html)?.[1] ?? "").split(/\s+/).filter(Boolean), dedupe = (xs) => [...new Map(xs.map((x) => [`${x.file}|${x.code}|${x.path}|${x.message}`, x])).values()];
var init_validate = __esm(() => {
  init_schemas();
  init_tokens();
  init_css();
  init_combos();
  init_render();
  init_tpl();
  init_io();
  UNSAFE = [
    { re: /<\s*script\b/i, what: "<script> 脚本" },
    { re: /<\s*(iframe|frame|frameset|object|embed|applet|portal)\b/i, what: "内嵌页面或插件（iframe / object / embed）" },
    { re: /<\s*(base|meta|link)\b/i, what: "<base> / <meta> / <link>（可改变页面地址、跳转或加载外部资源）" },
    { re: /<[^>]*\s(on[a-z]+)\s*=/i, what: "事件属性（onclick、onerror 等）" },
    { re: /(href|src|action|formaction|xlink:href|data)\s*=\s*["']?\s*(javascript|vbscript|data:text\/html)/i, what: "javascript: / data:text/html 地址" },
    { re: /\ssrcdoc\s*=/i, what: "srcdoc 属性" }
  ];
  PAGE_SEL = /^(html|body)([:\[][^\s>+~]*)?$/;
  PAGE_PROP = /^(background(-color|-image)?|(min-|max-)?(height|width)|margin|padding|overflow(-[xy])?)$/;
});

// src/core/pattern.ts
function renderNode(n, p, opts, depth) {
  const pad = opts.indent === false ? "" : "  ".repeat(depth);
  const nl = opts.indent === false ? "" : `
`;
  if ("region" in n) {
    const tag = n.tag ?? "div";
    const inner = (n.children ?? []).map((c) => renderNode(c, p, opts, depth + 1)).join(nl);
    const content = n.region === p.contentArea ? `${pad}  ${CONTENT_START}${nl}${inner}${inner ? nl : ""}${pad}  ${CONTENT_END}` : inner;
    return `${pad}<${tag}${cls(n.class, opts.prefix, opts.keep)}>${nl}${content}${content ? nl : ""}${pad}</${tag}>`;
  }
  if ("component" in n) {
    const c = opts.components.get(n.component);
    if (!c)
      throw new Error(`Pattern ${p.id} 引用的组件 ${n.component} 不存在`);
    const when = { ...n.props ?? {}, ...n.state ? { [c.states.key]: n.state } : {} };
    return pad + renderCombo(c, when, { ...opts, slots: n.slots, unframe: true }).html;
  }
  if ("text" in n) {
    const tag = n.tag ?? "div";
    return `${pad}<${tag}${cls(n.class, opts.prefix, opts.keep)}>${escapeHtml(n.text)}</${tag}>`;
  }
  if ("repeat" in n) {
    return Array.from({ length: n.repeat }, (_, i) => {
      const v = n.vary?.[i];
      const node = v && "component" in n.node ? { ...n.node, props: { ...n.node.props ?? {}, ...v.props ?? {} }, slots: { ...n.node.slots ?? {}, ...v.slots ?? {} }, ...v.state ? { state: v.state } : {} } : n.node;
      return renderNode(node, p, opts, depth);
    }).join(nl);
  }
  return pad + prefixClasses(opts.attrs === false ? n.html : tagIdentities(n.html, opts.identities), opts.prefix, opts.keep);
}
var CONTENT_START = "<!-- ===== 内容区开始：只改这里面的内容 ===== -->", CONTENT_END = "<!-- ===== 内容区结束 ===== -->", cls = (c, prefix, keep) => c ? ` class="${escapeHtml(prefix ? c.split(/\s+/).filter(Boolean).map((x) => keep?.has(x) ? x : `${prefix}-${x}`).join(" ") : c)}"` : "", renderPattern = (p, opts) => renderNode(p.layout, p, opts, 0);
var init_pattern = __esm(() => {
  init_tpl();
  init_render();
});

// src/core/preview.ts
function componentPreviewHtml(c, src, opts = {}) {
  const list = renderCombos(c, { attrs: true, identities: identitiesOf(src.components.map((x) => x.data)) });
  const def = list.find((x) => c.props.every((p) => x.when[p.key] === p.default) && x.when[c.states.key] === c.states.default) ?? list[0];
  const data = {
    axes: [...c.props.map((p) => ({ key: p.key, label: p.label, values: p.values })), { key: c.states.key, label: c.states.label, values: c.states.values }],
    default: def.key,
    combos: Object.fromEntries(list.map((x) => [x.key, x.html])),
    ...opts.bare ? { bare: true } : {}
  };
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(c.name)} ${escapeHtml(c.enName)}</title>
${pageCss(src, rulesCss(c.styles.rules))}
<style>[hidden]{display:none!important}${FRAME}#ds-stage{display:block;margin:0;border:0;background:transparent;padding:24px;min-height:120px}${NO_SCROLLBAR}</style>
</head><body>
<div id="ds-switch" style="all:initial;display:block"></div>
<div id="ds-stage"></div>
<script type="application/json" id="ds-preview-data">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>
${SWITCHER}
</body></html>
`;
}
function patternPreviewHtml(p, src) {
  const components = new Map(src.components.map((c) => [c.data.id, c.data]));
  const compCss = src.components.map((c) => rulesCss(c.data.styles.rules)).join("");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(p.name)}</title>
${pageCss(src, compCss + rulesCss(p.styles?.rules ?? []))}
<style>html,body{overflow:auto}${NO_SCROLLBAR}</style>
</head><body style="width:${p.preview?.width ?? 1440}px">
${renderPattern(p, { components, identities: identitiesOf(src.components.map((x) => x.data)) })}
</body></html>
`;
}
var NO_SCROLLBAR = "html,body{scrollbar-width:none}html::-webkit-scrollbar,body::-webkit-scrollbar{display:none}", FRAME = "html,body{margin:0!important;padding:0!important;border:0!important;background:#fff!important;min-height:0!important;height:auto!important;overflow:auto!important}", pageCss = (src, extra) => [tokensCss(src.tokens, src.system?.themes), ...src.vendoredCss ? [src.vendoredCss] : [], rulesCss(src.styles?.rules ?? []) + keyframesCss(src.styles?.keyframes), extra].map((c) => `<style>${c}</style>`).join(`
`), SWITCHER = `<script>
(() => {
  const data = JSON.parse(document.getElementById("ds-preview-data").textContent)
  const host = document.getElementById("ds-switch"), shadow = host.attachShadow({ mode: "open" })
  const stage = document.getElementById("ds-stage")
  // 和网站一致：标签 --text-2，下拉 1px --border-1 圆角 6px，聚焦品牌色
  shadow.innerHTML = '<style>:host{all:initial;display:block}:host([hidden]){display:none}.bar{display:block;box-sizing:border-box;margin:0;font:13px/1.6 "HarmonyOS Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:rgba(0,0,0,.6);text-align:left;padding:10px 16px;border-bottom:1px solid rgba(0,0,0,.1)}label{display:inline-flex;align-items:center;gap:8px;margin-right:20px}select{appearance:none;-webkit-appearance:none;font:inherit;color:rgba(0,0,0,.9);height:28px;padding:0 26px 0 10px;border:1px solid rgba(0,0,0,.1);border-radius:6px;background:#fff url("data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2710%27 height=%276%27%3E%3Cpath d=%27M1 1l4 4 4-4%27 fill=%27none%27 stroke=%27rgba(0,0,0,.4)%27 stroke-width=%271.4%27/%3E%3C/svg%3E") no-repeat right 9px center;cursor:pointer;outline:0}select:hover{border-color:rgba(0,0,0,.2)}select:focus{border-color:#0A59F7}</style><div class="bar"></div>'
  const root = shadow.querySelector(".bar")
  const sel = {}
  for (const axis of data.axes) {
    const l = document.createElement("label"); l.textContent = axis.label
    const s = document.createElement("select")
    for (const v of axis.values) { const o = document.createElement("option"); o.value = v.value; o.textContent = v.label; s.append(o) }
    s.onchange = () => show(nearest(axis.key, s.value)); l.append(s); root.append(l); sel[axis.key] = s
  }
  if (data.bare) host.hidden = true
  const current = () => data.axes.map((a) => a.key + "=" + sel[a.key].value).join("&")
  // 只列出真有组合的取值（外观和默认一样、被源规范或转化去掉的组合不列），否则选了没有反应。
  // 变体：只要有组合用到就列；状态（最后一轴）：当前变体下有组合才列
  const parse = (key) => Object.fromEntries(key.split("&").map((kv) => kv.split("=")))
  const keys = Object.keys(data.combos).map((k) => [k, parse(k)])
  const def = parse(data.default)
  const refresh = () => {
    const last = data.axes[data.axes.length - 1].key
    for (const a of data.axes) for (const o of sel[a.key].options) {
      const ok = a.key === last ? !!data.combos[current().replace(new RegExp("(^|&)" + a.key + "=[^&]*"), "$1" + a.key + "=" + o.value)] : keys.some(([, w]) => w[a.key] === o.value)
      o.hidden = o.disabled = !ok
    }
  }
  // 改了某一轴：其他轴尽量保持当前值；当前组合不存在时，选这个取值下和当前选择最接近（其次和默认最接近）的组合
  const nearest = (k, v) => {
    const cur = parse(current()); let best = null, score = -1
    for (const [key, w] of keys) {
      if (w[k] !== v) continue
      const sc = data.axes.reduce((n, a) => n + (w[a.key] === cur[a.key] ? 2 : 0) + (w[a.key] === def[a.key] ? 1 : 0), 0)
      if (sc > score) { best = key; score = sc }
    }
    return best ?? data.default
  }
  const show = (key) => {
    const c = data.combos[key] ? key : data.default
    for (const kv of c.split("&")) { const [k, v] = kv.split("="); if (sel[k]) sel[k].value = v }
    stage.innerHTML = data.combos[c]
    refresh()
    // an isolated (sandboxed) frame has an opaque origin where replaceState throws; the hash is only a convenience
    if (location.hash.slice(1) !== c) try { history.replaceState(null, "", "#" + c) } catch (e) {}
  }
  // 预览格契约的检查接口（src/core/frameCheck.ts；转化 Skill 的预览格运行时提供同样的接口）
  window.dsPreview = {
    axes: () => data.axes.map((a, i) => ({ key: a.key, label: a.label, state: i === data.axes.length - 1, options: [...sel[a.key].options].filter((o) => !o.hidden).map((o) => ({ value: o.value, label: o.textContent })) })),
    current: () => parse(current()),
    pick: (k, v) => show(nearest(k, String(v))),
    combos: () => Object.keys(data.combos),
    frame: { bar: host, stage },
  }
  addEventListener("hashchange", () => show(decodeURIComponent(location.hash.slice(1))))
  addEventListener("message", (e) => { if (e.data && typeof e.data.dsShow === "string") show(e.data.dsShow) })
  // the detail page sizes its iframe from this message (works under file:// too)
  const report = () => parent !== window && parent.postMessage({ pvHeight: document.documentElement.scrollHeight }, "*")
  new ResizeObserver(report).observe(document.body)
  show(decodeURIComponent(location.hash.slice(1)) || data.default)
})()
</script>`;
var init_preview = __esm(() => {
  init_tpl();
  init_render();
  init_pattern();
  init_tokens();
});

// src/core/renderCheck.ts
import { existsSync as existsSync3, readdirSync as readdirSync3 } from "node:fs";
import os from "node:os";
import path4 from "node:path";
function findChromium() {
  if (process.env.DS_KIT_CHROMIUM && existsSync3(process.env.DS_KIT_CHROMIUM))
    return process.env.DS_KIT_CHROMIUM;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? path4.join(os.homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  if (!existsSync3(cache))
    return;
  const candidates = readdirSync3(cache).filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d)).sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()));
  for (const d of candidates) {
    for (const rel of [
      "chrome-headless-shell-mac-arm64/chrome-headless-shell",
      "chrome-headless-shell-mac-x64/chrome-headless-shell",
      "chrome-headless-shell-linux64/chrome-headless-shell",
      "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
      "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
      "chrome-linux/chrome"
    ]) {
      const p = path4.join(cache, d, rel);
      if (existsSync3(p))
        return p;
    }
  }
  return;
}
async function loadChromium() {
  try {
    return (await import("playwright-core")).chromium;
  } catch {}
  const { createRequire: createRequire2 } = await import("node:module");
  for (const base of [import.meta.url, path4.join(process.cwd(), "noop.js")])
    for (const name of ["playwright", "playwright-core"])
      try {
        return createRequire2(base)(name).chromium;
      } catch {}
  return;
}
async function openBrowser() {
  const chromium = await loadChromium();
  if (!chromium)
    return;
  const exe = findChromium();
  try {
    return await chromium.launch({ ...exe ? { executablePath: exe } : {}, timeout: 1e4 });
  } catch {
    return;
  }
}
async function renderChecks(src, components, browser) {
  const own = browser ?? await openBrowser();
  if (!own)
    return [{ code: "RENDER_SKIPPED", level: "warning", file: "", path: "", message: "环境里没有可用的无头浏览器，渲染检查未做", hint: "安装 Playwright Chromium 或设置 DS_KIT_CHROMIUM" }];
  const base = tokensCss(src.tokens, src.system?.themes) + (src.vendoredCss ?? "") + rulesCss(src.styles?.rules ?? []) + keyframesCss(src.styles?.keyframes);
  const page = await own.newPage({ viewport: { width: 1600, height: 900 }, javaScriptEnabled: false });
  await page.route?.("**/*", (r) => /^(data|about|blob):/.test(r.request().url()) ? r.continue() : r.abort());
  const out = [];
  try {
    for (const c of components) {
      const file = src.components.find((x) => x.data.id === c.id)?.file ?? `components/${c.category}/${c.id}/component.json`;
      const css = base + rulesCss(c.styles.rules);
      for (const x of renderCombos(c)) {
        await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="stage" style="box-sizing:content-box;width:${c.preview?.width ?? 600}px;padding:16px">${x.html}</div></body></html>`);
        const r = await page.evaluate(() => {
          const stage = document.getElementById("stage");
          const el = stage.firstElementChild;
          if (!el)
            return { w: 0, h: 0, stage: 0, overflow: false };
          const pad = 32;
          const base2 = stage.clientWidth - pad;
          stage.style.width = "min-content";
          const own2 = Math.ceil(el.getBoundingClientRect().width);
          stage.style.width = `${Math.max(base2, own2)}px`;
          const b = el.getBoundingClientRect();
          return { w: b.width, h: b.height, stage: stage.clientWidth - pad, overflow: stage.scrollWidth > stage.clientWidth + 1 };
        });
        if (r.w < 1 || r.h < 1)
          out.push({ code: "RENDER_EMPTY", level: "error", file, path: "/template", message: `组合 ${x.key} 渲染后不可见（宽 ${Math.round(r.w)}，高 ${Math.round(r.h)}）` });
        if (r.overflow)
          out.push({ code: "RENDER_OVERFLOW", level: "error", file, path: "/template", message: `组合 ${x.key} 的内容超出了组件自身宽度（舞台 ${Math.round(r.stage)}px）` });
      }
    }
  } finally {
    await page.close();
    if (!browser)
      await own.close();
  }
  return out;
}
var init_renderCheck = __esm(() => {
  init_render();
  init_tokens();
});

// src/core/frameCheck.ts
var init_frameCheck = __esm(() => {
  init_renderCheck();
});

// src/core/version.ts
var KIT_VERSION = "0.4.1";

// src/core/aliases.ts
function cmpVersion(a, b) {
  const x = num(a), y = num(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}
function tokenAliases(doc, version) {
  const out = {};
  for (const [old, a] of Object.entries(doc.aliases ?? {})) {
    if (!aliasLive(a.until, version) || doc.tokens[old])
      continue;
    let to = a.to;
    for (let i = 0;i < 10 && !doc.tokens[to] && doc.aliases?.[to]; i++)
      to = doc.aliases[to].to;
    if (doc.tokens[to])
      out[old] = to;
  }
  return out;
}
function tokenAliasesCss(doc, version) {
  const lines = Object.entries(tokenAliases(doc, version)).flatMap(([old, to]) => {
    const v = doc.tokens[to].$value;
    return typeof v === "string" ? [`  --${old}: var(--${to});`] : Object.keys(v).map((k) => `  --${old}-${kebab(k)}: var(--${to}-${kebab(k)});`);
  });
  return lines.length ? `/* 改名后保留的旧名，新页面请用新名 */
:root{
${lines.join(`
`)}
}
` : "";
}
function aliasRules(rules, map) {
  const pairs = Object.entries(map);
  if (!pairs.length)
    return rules;
  return rules.map((r) => {
    const parts = r.selector.split(",").map((s) => s.trim());
    const extra = parts.flatMap((s) => {
      let out = s;
      for (const [old, to] of pairs)
        out = out.replace(classRe(to, "g"), `.${old}`);
      return out !== s ? [out] : [];
    });
    return extra.length ? { ...r, selector: [...parts, ...extra].join(",") } : r;
  });
}
function renameClassIn(value, from, to) {
  const re = new RegExp(`(^|[\\s."'])${from.replace(/[-]/g, "\\-")}(?![\\w-])`, "g");
  return JSON.parse(JSON.stringify(value), (_k, v) => typeof v === "string" ? v.replace(re, `$1${to}`) : v);
}
var SEMVER, num = (v) => (SEMVER.exec(v) ?? ["", "0", "0", "0"]).slice(1).map(Number), aliasLive = (until, version) => cmpVersion(version, until) < 0, aliasUntil = (lastPublished) => `${(lastPublished ? num(lastPublished)[0] : 0) + 2}.0.0`, kebab = (k) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), classAliases = (c, version) => Object.fromEntries((c.aliases ?? []).filter((a) => aliasLive(a.until, version)).map((a) => [a.from, a.to])), classRe = (c, flags = "") => new RegExp(`\\.${c.replace(/[-]/g, "\\-")}(?![\\w-])`, flags);
var init_aliases = __esm(() => {
  SEMVER = /^(\d+)\.(\d+)\.(\d+)/;
});

// src/build/intents.ts
function intentRules(sys) {
  const t = sys.texts ?? { summary: "" };
  const flows = sys.workflows ?? [];
  const custom = (sys.intents ?? []).map((x, i) => ({ id: x.id ?? `custom-${i + 1}`, when: x.when, ...x.examples?.length ? { examples: join(x.examples) } : {}, action: x.action }));
  return [
    { id: "chat", when: "闲聊、问候、与界面无关", examples: "Hi、谢谢、帮我写周报", action: "直接回答，不读本包任何文件。" },
    { id: "ask", when: "询问规范", ...t.askExamples?.length ? { examples: join(t.askExamples) } : {}, action: "读 `README.md`，需要时搜 `tokens/tokens.md` 或打开对应组件的 `components/<英文名>/README.md`。只用文字回答，不生成页面。" },
    { id: "make", when: "生成或修改界面", ...t.makeExamples?.length ? { examples: join(t.makeExamples) } : {}, action: "按 `SKILL.md` 的「读取顺序」和「生成步骤」做，最后运行 `scripts/check.mjs` 自检。" },
    { id: "follow-up", when: "上一轮在生成或修改原型，这一轮是简短修改", examples: "换颜色、加一列、改文案、加一个弹窗", action: "也按「生成或修改界面」处理，改已有文件。" },
    ...custom,
    {
      id: "special",
      when: "专项任务",
      ...t.specialExamples?.length ? { examples: join(t.specialExamples) } : {},
      action: flows.length ? `本包不处理，用 skill 工具加载登记的源 Skill：${flows.map((w) => `${w.when} → \`${w.skill}\``).join("；")}。skill 工具找不到时告诉用户需要先安装，不要用本包硬做。` : "本包不处理。告诉用户当前不支持，不要用本包硬做。"
    },
    { id: "unsure", when: "拿不准", action: "按「询问规范」处理，并用一句话问用户是否要生成页面。" }
  ];
}
var join = (xs) => (xs ?? []).filter(Boolean).join("、"), intentsMarkdown = (rules) => rules.map((r) => `- **${r.when}**${r.examples ? `（${r.examples}）` : ""}：${r.action}`).join(`
`);

// src/build/build.ts
import { readFileSync as readFileSync3 } from "node:fs";
import path5 from "node:path";
function ordered(items, index) {
  const byId = new Map(items.map((x) => [x.data.id, x.data]));
  const out = [];
  const cats = [...index?.categories ?? []].sort((a, b) => a.order - b.order);
  for (const c of cats)
    for (const id of c.items)
      if (byId.has(id))
        out.push({ cat: c, item: byId.get(id) }), byId.delete(id);
  for (const t of [...byId.values()].sort((a, b) => a.id.localeCompare(b.id)))
    out.push({ cat: { id: t.category, label: t.category }, item: t });
  return out;
}
function tokenView(src) {
  const doc = src.tokens;
  const sys = src.system;
  const out = { format: "octo-tokens/1", name: sys.name, themes: sys.themes, remBase: 16 };
  const entry = (n, t) => ({
    name: n,
    token: n,
    value: tokenText(resolve(doc.tokens, n)),
    ref: refOf(t.$value) ?? null,
    desc: t.description ?? "",
    src: t.meta?.src ?? [],
    ...Object.fromEntries(Object.entries(t.modes ?? {}).map(([m, v]) => [m, tokenText(typeof v === "string" && refOf(v) ? resolve(doc.tokens, refOf(v)) : v)]))
  });
  const families = [];
  for (const g of [...doc.groups].sort((a, b) => a.order - b.order)) {
    const sec = SECTION[g.category] ?? "other";
    const list = Object.entries(doc.tokens).filter(([, t]) => t.group === g.id);
    const fam = list.filter(([, t]) => t.$type === "fontFamily");
    for (const [n, t] of fam) {
      const stack = tokenText(resolve(doc.tokens, n));
      families.push({ name: n, token: n, stack, names: stack.split(",").map((s2) => s2.trim().replace(/^"|"$/g, "")), desc: t.description ?? "", ref: refOf(t.$value) ?? null, src: t.meta?.src ?? [] });
    }
    const rest = list.filter(([, t]) => t.$type !== "fontFamily");
    if (!rest.length)
      continue;
    const kind = sec === "color" && rest.every(([, t]) => t.tier === "primitive") ? "palette" : sec === "typography" ? rest.every(([, t]) => t.$type === "fontWeight") ? "weights" : "styles" : undefined;
    const s = out[sec] ??= { ...SECTION_TITLE[sec] ? { title: SECTION_TITLE[sec] } : {}, groups: [] };
    const tokens = kind === "styles" ? textStyles(rest, doc, g.id) : rest.map(([n, t]) => entry(n, t));
    s.groups.push({ id: g.id, label: g.label, ...kind ? { kind } : {}, ...g.heading ? { heading: g.heading } : {}, tokens });
  }
  if (families.length)
    (out.typography ??= { title: SECTION_TITLE.typography, groups: [] }).families = families;
  return out;
}
function textStyles(list, doc, group) {
  const all = doc.tokens;
  const val = (n) => n && all[n] ? tokenText(resolve(all, n)) : null;
  const pairs = new Map(textStylesOf(doc, group).map((s) => [s.name, s]));
  return list.flatMap(([n, t]) => {
    const base = { name: n, token: n, category: "", desc: t.description ?? "", src: t.meta?.src ?? [] };
    if (t.$type === "typography" && typeof t.$value === "object") {
      const v = t.$value;
      return [{ ...base, fontSize: v.fontSize, lineHeight: v.lineHeight, fontWeight: v.fontWeight ?? null, refs: {} }];
    }
    const s = pairs.get(n);
    if (!s)
      return [];
    return [{ ...base, fontSize: val(n), lineHeight: val(s.lineHeight), fontWeight: val(s.fontWeight), refs: { fontSize: n, ...s.lineHeight ? { lineHeight: s.lineHeight } : {}, ...s.fontWeight ? { fontWeight: s.fontWeight } : {} } }];
  });
}
function componentSpec(c, cat, src) {
  const p = c.design?.pixso;
  return {
    name: c.enName,
    title: c.name,
    id: c.id,
    group: cat,
    status: c.status,
    summary: c.docs.summary,
    parts: c.docs.parts ?? [],
    use: c.docs.use,
    dont: c.docs.dont ?? [],
    variants: c.props.map((x) => ({ key: x.key, label: x.label, options: x.values, default: x.default })),
    states: { key: c.states.key, label: c.states.label, options: c.states.values.map(({ value, label }) => ({ value, label })), default: c.states.default },
    tokens: usedTokens(c.styles.rules, src.tokens.tokens),
    pixso: p ? { url: p.url ?? null, fileKey: p.fileKey, nodeId: p.nodeId, componentKey: p.componentKey ?? null, designName: p.designName ?? null } : null,
    preview: { file: `${c.name}-${c.enName}.html`, matrix: "preview.json" }
  };
}
function componentMatrix(c) {
  const file = `${c.name}-${c.enName}.html`;
  const def = renderCombo(c, {}, { attrs: false });
  return {
    keys: [...c.props.map((p) => p.key), c.states.key],
    default: def.when,
    variants: c.props.map((p) => ({ key: p.key, label: p.label, options: p.values })),
    states: { mode: "single", key: c.states.key, label: c.states.label, options: c.states.values.map(({ value, label }) => ({ value, label })) },
    combos: Object.fromEntries(renderCombos(c, { attrs: false }).map((x) => [x.key, `${file}#${x.key}`]))
  };
}
function snippetsHtml(c, prefix, css, identities, keep, tokens = {}) {
  const list = renderCombos(c, { prefix, identities, keep, unframe: true });
  const tv = (prop, name) => tokens[name] ? `${prop}:var(--${name})` : "";
  const h3 = ["margin:0 0 8px", tv("font-size", "font-size-small"), tv("font-weight", "font-weight-normal")].filter(Boolean).join(";");
  const h1 = tv("font-size", "font-size-medium");
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(c.name)} ${escapeHtml(c.enName)} 片段</title>
<link rel="stylesheet" href="../../tokens/tokens.css"><link rel="stylesheet" href="../${css}">
<style>body{margin:0;padding:24px}section{margin:0 0 24px}h3{${h3}}</style>
</head><body class="${prefix}-root">
<h1${h1 ? ` style="${h1}"` : ""}>${escapeHtml(c.name)} ${escapeHtml(c.enName)}</h1>
${list.map((x) => `<section id="${sectionId(x.key)}" data-combo="${escapeHtml(x.key)}">
<h3>${escapeHtml(x.labels.join(" · "))}</h3>
<!-- 片段开始 -->
${x.html}
<!-- 片段结束 -->
</section>`).join(`
`)}
</body></html>
`;
}
function componentReadme(c, cat, prefix, src, identities) {
  const p = c.design?.pixso;
  const keep = src.vendoredClasses;
  const def = renderCombo(c, {}, { prefix, identities, keep, unframe: true });
  const first = c.props[0];
  const existing = expand(c);
  const variants = first ? first.values.filter((v) => v.value !== first.default).flatMap((v) => {
    const w = existing.find((e) => e.when[first.key] === v.value && e.when[c.states.key] === c.states.default) ?? existing.find((e) => e.when[first.key] === v.value);
    return w ? [renderCombo(c, w.when, { prefix, identities, keep, unframe: true })] : [];
  }) : [];
  const toks = usedTokens(c.styles.rules, src.tokens.tokens);
  const list = (title, items) => items?.length ? [`## ${title}`, "", ...items.map((x) => `- ${x}`), ""] : [];
  return [
    `# ${c.name} ${c.enName}`,
    "",
    c.docs.summary,
    "",
    `分组：${cat}。组件 id：\`${c.id}\`。`,
    "",
    ...p ? [`> 已关联 Pixso 设计组件「${p.designName ?? c.enName}」。复制片段时**保留根元素的 \`data-ds-component\` 和 \`data-pixso-*\` 属性**，只改文字和数量；导入 Pixso 画板时靠它们还原成设计组件。${p.identityClass ? `页面里**凡是带 \`${prefix}-${p.identityClass}\` 类的元素都是${c.name}**，都要带这些属性（自检会查）。` : ""}`, ""] : [],
    ...list("怎么用", c.docs.use),
    ...list("不要", c.docs.dont),
    ...list("组成", c.docs.parts),
    ...c.props.flatMap((x) => [`## ${x.label}（\`${x.key}\`）`, "", x.values.map((v) => `\`${v.value}\` ${v.label}${v.value === x.default ? "（默认）" : ""}`).join(" · "), ""]),
    `## ${c.states.label}`,
    "",
    c.states.values.map((v) => `\`${v.value}\` ${v.label}`).join(" · "),
    "",
    ...toks.length ? ["## 用到的 Token", "", toks.map((t) => `\`${t}\``).join(" "), ""] : [],
    "## 代码片段",
    "",
    `复制下面的 HTML 使用（需已引入 tokens.css 和 ${prefix}.css）。真实页面里交互态由 CSS 自动处理，不要手写 ${FROZEN.map((f) => `\`${prefix}-${f}\``).join("、")} 这些「定格展示」类。其他组合在同目录 \`snippets.html\` 里按 \`id\` 找。`,
    "",
    `默认（${def.labels.join(" · ")}）：`,
    "",
    "```html",
    def.html,
    "```",
    "",
    ...variants.flatMap((v) => [`${v.labels.join(" · ")}：`, "", "```html", v.html, "```", ""])
  ].join(`
`);
}
function patternReadme(p) {
  const list = (title, items) => items?.length ? [`## ${title}`, "", ...items.map((x) => `- ${x}`), ""] : [];
  return [`# ${p.name}`, "", p.docs.summary, "", ...list("适用", p.docs.useWhen), ...list("结构", p.docs.structure), ...list("规则", p.docs.rules), "## 起点", "", "用 `cp` 复制 [template.html](template.html)，只编辑内容区开始 / 结束注释之间的部分。", ""].join(`
`);
}
function patternTemplate(p, prefix, css, components, identities, keep) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(p.name)}</title>
<link rel="stylesheet" href="../../tokens/tokens.css">
<link rel="stylesheet" href="../../components/${css}">
</head>
<body class="${prefix}-root" style="margin:0">
${renderPattern(p, { components, prefix, identities, keep })}
</body>
</html>
`;
}
function tokensMd(src) {
  const doc = src.tokens;
  const lines = [`# ${src.system.name} Token 速查`, "", "生成页面时用 `var(--名字)` 引用。先按「用途」找，找不到再看基础色板；基础色板不直接用于界面控件。", ""];
  for (const g of [...doc.groups].sort((a, b) => a.order - b.order)) {
    const list = Object.entries(doc.tokens).filter(([, t]) => t.group === g.id);
    if (!list.length)
      continue;
    lines.push(`## ${g.label}`, "", "| Token | 值 | 引用 | 用途 |", "| --- | --- | --- | --- |");
    for (const [n, t] of list)
      lines.push(`| \`${n}\` | ${tokenText(resolve(doc.tokens, n)).replace(/\|/g, "/")} | ${refOf(t.$value) ? `\`${refOf(t.$value)}\`` : ""} | ${(t.description ?? "").replace(/\|/g, "/")} |`);
    lines.push("");
  }
  return lines.join(`
`);
}
function build(src, opts) {
  const { system: sys, tokens: doc } = src;
  const prefix = sys.prefix, cssFile = `${prefix}.css`;
  const comps = ordered(src.components, src.componentIndex);
  const pats = ordered(src.patterns, src.patternIndex);
  const components = new Map(src.components.map((c) => [c.data.id, c.data]));
  const identities = identitiesOf(src.components.map((c) => c.data));
  const want = (id) => !opts.only || opts.only.includes(id);
  const files = new Map;
  const put = (p, s) => files.set(p, s);
  const guide = (target) => (src.guides?.docs ?? []).filter((d) => d.targets.includes(target)).map((d) => fillTokens(src.guideFiles[d.file] ?? "", doc.tokens)).join(`

`);
  const tcss = tokensCss(doc, sys.themes) + tokenAliasesCss(doc, opts.version);
  const live = comps.filter((x) => x.item.status !== "deprecated");
  put("site/token.css", tcss);
  put("site/token.json", json(tokenView(src)));
  put("site/design.md", guide("site.overview"));
  put("site/preview.css", [src.vendoredCss ?? "", rulesCss(src.styles?.rules ?? []) + keyframesCss(src.styles?.keyframes), ...comps.map((x) => rulesCss(x.item.styles.rules)), ...pats.map((x) => rulesCss(x.item.styles?.rules ?? []))].join(""));
  const catLabels = (list) => [...new Set(list.map((x) => x.cat.label))];
  put("site/components/index.json", json({ groups: catLabels(comps), items: comps.map((x) => `${x.cat.label}/${x.item.id}/spec.json`) }));
  put("site/patterns/index.json", json({ groups: catLabels(pats), items: pats.map((x) => `${x.cat.label}/${x.item.id}/spec.json`) }));
  for (const { cat, item: c } of comps) {
    if (!want(c.id))
      continue;
    const dir = `site/components/${cat.label}/${c.id}`;
    put(`${dir}/spec.json`, json(componentSpec(c, cat.label, src)));
    put(`${dir}/preview.json`, json(componentMatrix(c)));
    put(`${dir}/${c.name}-${c.enName}.html`, componentPreviewHtml(c, src));
  }
  for (const { cat, item: p } of pats) {
    if (!want(p.id))
      continue;
    const dir = `site/patterns/${cat.label}/${p.id}`;
    put(`${dir}/spec.json`, json({ name: p.id, title: p.name, id: p.id, group: cat.label, summary: p.docs.summary, useWhen: p.docs.useWhen ?? [], structure: p.docs.structure ?? [], rules: p.docs.rules ?? [], preview: { file: `${p.name}.html` } }));
    put(`${dir}/${p.name}.html`, patternPreviewHtml(p, src));
  }
  const mappings = Object.fromEntries(comps.filter((x) => x.item.design?.pixso).map(({ item: c }) => {
    const owner = [...classesOf(c.styles.rules[0]?.selector ?? "")][0];
    const ic = c.design.pixso.identityClass;
    return [c.id, { ...c.design.pixso, component: c.id, name: c.enName, folder: c.enName, rootClass: owner ? `${prefix}-${owner}` : null, identityClass: ic ? `${prefix}-${ic}` : null }];
  }));
  put("site/pixso/mappings.json", json(mappings));
  put("agent/mappings.json", json(mappings));
  const vendored = !!src.vendoredCss;
  const agentCss = [
    ...vendored ? [`${src.vendoredCss.trim()}
`] : [],
    rulesCss((src.styles?.rules ?? []).map((r) => r.selector.trim() === "body" ? { ...r, selector: "body,.root" } : r), { prefix, twinOf: ((t2) => (i) => t2.get(i))(baseTwins(src.styles?.rules ?? [], comps.map((x) => x.item)).twins) }),
    keyframesCss(src.styles?.keyframes),
    ...comps.map((x) => rulesCss(aliasRules(x.item.styles.rules, classAliases(x.item, opts.version)), x.item.styles.mode === "vendored" ? {} : ((r) => ({ prefix, pseudo: r.map, important: r.important }))(interactionClasses(x.item, [...x.item.styles.rules, ...src.styles?.rules ?? []])))),
    ...pats.map((x) => rulesCss(x.item.styles?.rules ?? [], { prefix }))
  ].join("");
  const stamp = (what) => `/* ${sys.name} ${opts.version} · ${what} */
`;
  put(`agent/components/${cssFile}`, stamp("组件样式") + agentCss);
  put("agent/tokens/tokens.css", stamp("Token") + tcss);
  put("agent/tokens/tokens.md", tokensMd(src));
  put("agent/README.md", guide("agent.readme"));
  const linked = new Set(Object.keys(mappings));
  const byCat = new Map;
  for (const x of live)
    byCat.set(x.cat.label, [...byCat.get(x.cat.label) ?? [], x]);
  put("agent/components/index.md", [
    `# ${sys.name} 组件目录`,
    "",
    `先在这里挑组件，再只打开要用的组件文件夹（\`<英文名>/README.md\`）。${pats.length ? "页面级骨架在 `../patterns/index.md`。" : ""}`,
    "",
    ...[...byCat].flatMap(([label, list]) => [
      `## ${label}`,
      "",
      "| 组件 | 中文 | 是什么 / 什么时候用 | 片段数 | Pixso |",
      "| --- | --- | --- | --- | --- |",
      ...list.map(({ item: c }) => `| [${c.enName}](${c.enName}/README.md) | ${c.name} | ${c.docs.summary.replace(/\|/g, "/")} | ${renderCombos(c, { attrs: false }).length} | ${linked.has(c.id) ? "已关联" : ""} |`),
      ""
    ])
  ].join(`
`));
  for (const { cat, item: c } of live) {
    if (!want(c.id))
      continue;
    put(`agent/components/${c.enName}/README.md`, componentReadme(c, cat.label, prefix, src, identities));
    put(`agent/components/${c.enName}/snippets.html`, snippetsHtml(c, prefix, cssFile, identities, src.vendoredClasses, doc.tokens));
  }
  if (pats.length) {
    put("agent/patterns/index.md", [
      `# ${sys.name} 页面骨架`,
      "",
      "| 骨架 | 适用 | 文件 |",
      "| --- | --- | --- |",
      ...pats.map(({ item: p }) => `| ${p.name} | ${p.docs.summary.replace(/\|/g, "/")} | [${p.id}/README.md](${p.id}/README.md) |`),
      ""
    ].join(`
`));
    for (const { item: p } of pats) {
      if (!want(p.id))
        continue;
      put(`agent/patterns/${p.id}/README.md`, patternReadme(p));
      put(`agent/patterns/${p.id}/template.html`, patternTemplate(p, prefix, cssFile, components, identities, src.vendoredClasses));
    }
  }
  const own = vendored ? agentCss.slice(src.vendoredCss.trim().length + 1) : agentCss;
  const classes = [...new Set([`${prefix}-root`, ...own.replace(/\{[^}]*\}/g, "{}").split("}").flatMap((r) => [...classesOf(r.split("{")[0])]), ...src.vendoredClasses])].sort();
  const checkData = {
    prefix: `${prefix}-`,
    rootClass: `${prefix}-root`,
    cssFile,
    tokens: Object.keys(doc.tokens).flatMap((n) => typeof doc.tokens[n].$value === "string" ? [n] : Object.keys(doc.tokens[n].$value).map((k) => `${n}-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`)).sort(),
    localVars: [...new Set([...agentCss.matchAll(/(?:^|[{;])\s*--([\w-]+)\s*:/g)].map((m) => m[1]))].sort(),
    classes,
    frozen: FROZEN.map((f) => `${prefix}-${f}`),
    vendored,
    renamed: {
      tokens: tokenAliases(doc, opts.version),
      classes: Object.fromEntries(comps.flatMap((x) => Object.entries(classAliases(x.item, opts.version)).map(([o, n]) => [`${prefix}-${o}`, `${prefix}-${n}`])))
    },
    deprecated: Object.fromEntries(comps.filter((x) => x.item.status === "deprecated").flatMap((x) => {
      const root = /^\.([A-Za-z_][\w-]*)/.exec(x.item.styles.rules[0]?.selector.trim() ?? "")?.[1];
      return root ? [[`${prefix}-${root}`, `${x.item.name} ${x.item.enName}`]] : [];
    })),
    mappings: Object.fromEntries(Object.entries(mappings).map(([id, m]) => [id, { fileKey: m.fileKey, nodeId: m.nodeId, name: m.name, folder: m.folder, rootClass: m.rootClass, identityClass: m.identityClass }]))
  };
  put("agent/scripts/check.mjs", readFileSync3(path5.join(TEMPLATES_DIR, "check.mjs"), "utf8").replace("__DATA__", JSON.stringify(checkData)).replace(/__NAME__/g, sys.name).replace(/__KIT__/g, KIT_VERSION).replace(/__PREFIX__/g, `${prefix}-`).replace(/__CSS__/g, cssFile).replace(/__ROOT__/g, `${prefix}-root`));
  const dirName = `${sys.id}-design-system`;
  const t = sys.texts;
  const rules = (sys.domainRules ?? []).filter((r) => r.scope !== "paradigm").map((r) => `- ${r.text}`);
  const idRule = Object.values(mappings).filter((m) => m.identityClass).map((m) => `\`${m.identityClass}\`（${m.name}）`);
  if (idRule.length)
    rules.push(`- 识别类：页面里带 ${idRule.join("、")} 的元素就是对应组件，**每一个都要带该组件的关联属性**（从片段复制根元素属性），自己写的也一样；自检会查。`);
  if (linked.size)
    rules.push(`- 已关联 Pixso 的组件（\`components/index.md\` 里标「已关联」）：每一处都从 README / snippets.html 复制完整片段，**不要删改根元素的 \`data-ds-component\`、\`data-pixso-*\` 属性**，不要自己重写外层；自检会检查。`);
  const flows = sys.workflows ?? [];
  const intents = intentRules(sys);
  const intentText = intentsMarkdown(intents);
  put("agent/SKILL.md", render(readFileSync3(path5.join(TEMPLATES_DIR, "SKILL.md.tpl"), "utf8"), {
    dirName,
    skillDescription: t.skillDescription ?? t.summary,
    version: opts.version,
    name: sys.name,
    intro: fillTokens(t.intro ?? t.summary, doc.tokens),
    askExamples: (t.askExamples ?? []).join("、"),
    makeExamples: (t.makeExamples ?? []).join("、"),
    sourceSkills: flows.length ? flows.map((w) => `  - ${w.when}：加载 \`${w.skill}\``).join(`
`) : "  - （当前没有登记源 Skill）",
    hasPatterns: pats.length > 0,
    hasTemplates: pats.length > 0,
    noTemplates: pats.length === 0,
    cssFile,
    assetDir: `${sys.id}-assets`,
    rootClass: `${prefix}-root`,
    prefixMode: !vendored,
    tailwindMode: vendored,
    short: prefix,
    prefix: `${prefix}-`,
    stamp: `/* ${sys.name} ${opts.version} · Token */`,
    dataRules: "",
    extraRules: rules.join(`
`),
    intentRules: intentText
  }));
  const reg = JSON.parse(readFileSync3(path5.join(TEMPLATES_DIR, "OCTO_DESIGN_SYSTEM.template.json"), "utf8"));
  Object.assign(reg, {
    schema: "octo-design-system/0.1",
    id: sys.id,
    name: sys.name,
    version: opts.version,
    domain: sys.domain,
    summary: fillTokens(t.summary, doc.tokens),
    knowledge: { entry: "SKILL.md", guide: "README.md", tokensCss: "tokens/tokens.css", tokensRef: "tokens/tokens.md", componentsCss: `components/${cssFile}`, components: "components/index.md", ...pats.length ? { patterns: "patterns/index.md" } : {}, check: "scripts/check.mjs" },
    workflows: [
      { id: "generate-prototype", by: "platform", level: "L2", when: "生成或修改页面、组件的 HTML 原型" },
      { id: "spec-qa", by: "platform", level: "L1", when: `询问${sys.name}的颜色、字号、间距、组件用法` },
      ...flows.map((w) => ({ id: w.id, by: "source-skill", skill: w.skill, level: "L3", when: w.when, ...w.note ? { note: w.note } : {} }))
    ],
    source: { spec: sys.provenance?.importedFrom ?? "", converter: `octo-ds-kit ${KIT_VERSION}` },
    octo: { skillName: dirName, installTo: `~/.config/octo/skill/${dirName}/` }
  });
  reg.routing = { ...reg.routing, rules: intents, text: intentText };
  reg.loading.L1.example = (t.askExamples ?? []).join("、");
  reg.loading.L2.example = (t.makeExamples ?? []).join("、");
  reg.loading.L3.example = (t.specialExamples ?? []).join("、");
  put("agent/OCTO_DESIGN_SYSTEM.json", JSON.stringify(reg, null, 2) + `
`);
  const sorted = new Map([...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return {
    files: sorted,
    stats: {
      components: comps.length,
      patterns: pats.length,
      combos: comps.reduce((n, x) => n + renderCombos(x.item, { attrs: false }).length, 0),
      tokens: Object.keys(doc.tokens).length,
      files: sorted.size,
      pixsoLinked: linked.size
    }
  };
}
var json = (v) => JSON.stringify(v, null, 1) + `
`, FROZEN, tokenText = (v) => v === undefined ? "" : typeof v === "string" ? v : Object.values(v).join(" / "), fillTokens = (text, tokens) => text.replace(/\{([a-z][a-z0-9-]*)\}/g, (m, n) => tokens[n] ? tokenText(resolve(tokens, n)) : m), usedTokens = (rules, tokens) => [...new Set(rules.flatMap((r) => r.declarations.flatMap((d) => varsIn(d.value))))].filter((n) => tokens[n]).sort(), SECTION, SECTION_TITLE, sectionId = (key) => key.replace(/&/g, "--").replace(/=/g, "-");
var init_build = __esm(() => {
  init_tpl();
  init_render();
  init_pattern();
  init_combos();
  init_preview();
  init_tokens();
  init_css();
  init_aliases();
  init_paths();
  FROZEN = ["hover", "hov", "focus", "active"];
  SECTION = { color: "color", spacing: "spacing", size: "spacing", radius: "radius", shadow: "shadow", typography: "typography", border: "other", other: "other" };
  SECTION_TITLE = { color: "颜色", spacing: "间距", radius: "圆角", typography: "字体", shadow: "阴影" };
});

// src/build/write.ts
import { createHash, randomBytes } from "node:crypto";
import { existsSync as existsSync4, mkdirSync, readdirSync as readdirSync4, readFileSync as readFileSync4, renameSync, rmSync, statSync as statSync2, writeFileSync } from "node:fs";
import path6 from "node:path";
function walk2(dir, base = dir) {
  if (!existsSync4(dir))
    return [];
  return readdirSync4(dir).sort().flatMap((n) => {
    const p = path6.join(dir, n);
    return statSync2(p).isDirectory() ? walk2(p, base) : [path6.relative(base, p).split(path6.sep).join("/")];
  });
}
function writeTree(dir, files, opts = {}) {
  const report = { written: [], unchanged: 0, removed: [] };
  for (const [rel, content] of files) {
    const p = path6.join(dir, rel);
    if (existsSync4(p) && readFileSync4(p, "utf8") === content) {
      report.unchanged++;
      continue;
    }
    mkdirSync(path6.dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, content);
    renameSync(tmp, p);
    report.written.push(rel);
  }
  if (opts.prune) {
    for (const rel of walk2(dir)) {
      if (files.has(rel) || rel === "release.json")
        continue;
      rmSync(path6.join(dir, rel));
      report.removed.push(rel);
    }
    pruneEmptyDirs(dir);
  }
  return report;
}
function pruneEmptyDirs(dir) {
  for (const n of readdirSync4(dir)) {
    const p = path6.join(dir, n);
    if (!statSync2(p).isDirectory())
      continue;
    pruneEmptyDirs(p);
    if (!readdirSync4(p).length)
      rmSync(p, { recursive: true });
  }
}
function sourceHash(sourceDir) {
  const h = createHash("sha256");
  for (const rel of walk2(sourceDir)) {
    if (rel.split("/").some((s) => s.startsWith(".")))
      continue;
    h.update(rel).update("\x00").update(readFileSync4(path6.join(sourceDir, rel))).update("\x00");
  }
  return `sha256:${h.digest("hex")}`;
}
function buildHash(files) {
  const h = createHash("sha256");
  for (const [rel, c] of files)
    h.update(rel).update("\x00").update(c).update("\x00");
  return `sha256:${h.digest("hex")}`;
}
function releaseManifest(r) {
  return {
    $schema: "octo-ds-release/1",
    systemId: r.systemId,
    releaseId: r.releaseId,
    version: r.version,
    note: r.note,
    publishedAt: r.publishedAt,
    ...r.publishedBy ? { publishedBy: r.publishedBy } : {},
    sourceHash: r.sourceHash,
    builder: { name: "octo-ds-kit", version: KIT_VERSION },
    schemas: Object.fromEntries(Object.entries(FORMATS).sort()),
    ...r.changes ? { changes: r.changes } : {},
    checks: r.checks,
    stats: r.stats
  };
}
var init_write = __esm(() => {
  init_schemas();
});

// src/store/diff.ts
function diffPaths(a, b, max = 30, base = "") {
  const out = [];
  const walk3 = (x, y, p) => {
    if (out.length >= max || JSON.stringify(x) === JSON.stringify(y))
      return;
    if (x && y && typeof x === "object" && typeof y === "object" && Array.isArray(x) === Array.isArray(y)) {
      for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])])
        walk3(x[k], y[k], p ? `${p}.${k}` : k);
      return;
    }
    const clip = (v) => v === undefined ? undefined : typeof v === "string" ? v.length > 300 ? v.slice(0, 300) + "…" : v : JSON.stringify(v).length > 300 ? JSON.stringify(v).slice(0, 300) + "…" : v;
    out.push({ path: p || "（整体）", before: clip(x), after: clip(y) });
  };
  walk3(a, b, base);
  return out;
}

// src/store/fsx.ts
import { randomBytes as randomBytes2 } from "node:crypto";
import { closeSync, existsSync as existsSync5, mkdirSync as mkdirSync2, openSync, readFileSync as readFileSync5, renameSync as renameSync2, rmSync as rmSync2, writeSync } from "node:fs";
import path7 from "node:path";
function writeAtomic(p, content) {
  mkdirSync2(path7.dirname(p), { recursive: true });
  const tmp = tmpName(p);
  writeFileSync2(tmp, content);
  renameSync2(tmp, p);
}
function writeFileSync2(p, content) {
  const fd = openSync(p, "wx");
  try {
    writeSync(fd, typeof content === "string" ? Buffer.from(content) : content);
  } finally {
    closeSync(fd);
  }
}
function readJson2(p, fallback) {
  if (!existsSync5(p)) {
    if (fallback !== undefined)
      return fallback;
    throw new DsError("NOT_FOUND", `找不到 ${path7.basename(p)}`, 404);
  }
  return JSON.parse(readFileSync5(p, "utf8"));
}
function queued(key, fn) {
  const prev = chains.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(key, next);
  next.finally(() => chains.get(key) === next && chains.delete(key)).catch(() => {});
  return next;
}
async function withLock(lockFile, role, fn, waitMs = 5000) {
  mkdirSync2(path7.dirname(lockFile), { recursive: true });
  const start = Date.now();
  for (;; ) {
    try {
      const fd = openSync(lockFile, "wx");
      writeSync(fd, JSON.stringify({ pid: process.pid, role, at: new Date().toISOString() }));
      closeSync(fd);
      break;
    } catch (e) {
      if (e.code !== "EEXIST")
        throw e;
      let holder;
      try {
        holder = JSON.parse(readFileSync5(lockFile, "utf8"));
      } catch {}
      if (holder && (Date.now() - Date.parse(holder.at) > STALE_MS || !alive(holder.pid))) {
        rmSync2(lockFile, { force: true });
        continue;
      }
      if (Date.now() - start > waitMs)
        throw new DsError("LOCKED", `设计系统正被${holder?.role === "admin" ? "管理后台" : holder?.role === "octo" ? " Octo" : "其他进程"}写入，请稍后再试`, 423, holder);
      await new Promise((r) => setTimeout(r, 25 + Math.random() * 50));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync2(lockFile, { force: true });
  }
}
var DsError, seq = 0, tmpName = (p) => `${p}.${process.pid}.${++seq}.${randomBytes2(4).toString("hex")}.tmp`, writeJson = (p, data) => writeAtomic(p, JSON.stringify(data, null, 1) + `
`), chains, STALE_MS = 60000, alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
var init_fsx = __esm(() => {
  DsError = class DsError extends Error {
    code;
    status;
    detail;
    constructor(code, message, status = 400, detail) {
      super(message);
      this.code = code;
      this.status = status;
      this.detail = detail;
    }
  };
  chains = new Map;
});

// src/store/transaction.ts
import { AsyncLocalStorage } from "node:async_hooks";
import path8 from "node:path";
function inStoreTransaction(ctx, fn) {
  const key = path8.resolve(ctx.root);
  const runner = runners.get(key);
  if (!runner || active.getStore() === key)
    return Promise.resolve().then(fn);
  return active.run(key, () => runner(ctx, async () => await fn()));
}
var runners, active;
var init_transaction = __esm(() => {
  runners = new Map;
  active = new AsyncLocalStorage;
});

// src/package/package.ts
import { spawnSync } from "node:child_process";
import { cpSync, existsSync as existsSync6, mkdirSync as mkdirSync3, mkdtempSync, readdirSync as readdirSync5, readFileSync as readFileSync6, rmSync as rmSync3, statSync as statSync3, writeFileSync as writeFileSync3 } from "node:fs";
import os2 from "node:os";
import path9 from "node:path";
function needsFixOf(sourceDir, errors) {
  const out = {};
  const uidOf = (file) => {
    if (!/^(components|patterns)\//.test(file))
      return file || "source";
    try {
      return JSON.parse(readFileSync6(path9.join(sourceDir, file), "utf8")).uid ?? file;
    } catch {
      return file;
    }
  };
  for (const e of errors)
    (out[uidOf(e.file)] ??= []).push(e);
  return out;
}
function openPackage(p) {
  if (statSync3(p).isDirectory())
    return { dir: p, cleanup: () => {} };
  const tmp = mkdtempSync(path9.join(os2.tmpdir(), "dskit-pkg-"));
  const r = spawnSync("unzip", ["-q", "-o", p, "-d", tmp], { encoding: "utf8" });
  if (r.status !== 0) {
    rmSync3(tmp, { recursive: true, force: true });
    throw new Error(`解压失败：${r.stderr || r.error?.message}`);
  }
  const entries = readdirSync5(tmp).filter((x) => !x.startsWith("__MACOSX"));
  const dir = !existsSync6(path9.join(tmp, "manifest.json")) && entries.length === 1 ? path9.join(tmp, entries[0]) : tmp;
  return { dir, cleanup: () => rmSync3(tmp, { recursive: true, force: true }) };
}
function checkPackage(dir) {
  const rej = (code, message, file = "manifest.json", p = "") => ({ ok: false, rejected: [{ code, level: "error", file, path: p, message }] });
  const mf = path9.join(dir, "manifest.json");
  if (!existsSync6(mf))
    return rej("IMPORT_MANIFEST", "包里没有 manifest.json");
  let m;
  try {
    m = JSON.parse(readFileSync6(mf, "utf8"));
  } catch {
    return rej("IMPORT_MANIFEST", "manifest.json 不是合法 JSON");
  }
  if (m.format !== PACKAGE_FORMAT)
    return rej("IMPORT_FORMAT", `不支持的格式版本 ${m.format ?? "（缺失）"}，支持：${PACKAGE_FORMAT}`, "manifest.json", "/format");
  const schema = schemaIssues("dsimport", m, "manifest.json");
  if (schema.length)
    return { ok: false, manifest: m, rejected: schema.map((i) => ({ ...i, code: "IMPORT_MANIFEST" })) };
  if (m.kit.split(".")[0] !== KIT_VERSION.split(".")[0])
    return rej("IMPORT_KIT_VERSION", `包由工具包 ${m.kit} 生成，后台是 ${KIT_VERSION}，主版本不同`, "manifest.json", "/kit");
  const src = path9.join(dir, "source");
  if (!existsSync6(path9.join(src, "system.json")))
    return rej("IMPORT_MANIFEST", "包里没有 source/system.json", "source/system.json");
  if (!existsSync6(path9.join(dir, REPORT_FILE)))
    return rej("IMPORT_MANIFEST", `包里没有 ${REPORT_FILE}`, REPORT_FILE);
  const hash = contentHash(src);
  if (hash !== m.contentHash)
    return rej("IMPORT_HASH", `内容哈希不一致（清单 ${m.contentHash}，实际 ${hash}）：包在生成后被改动过`, "manifest.json", "/contentHash");
  const sys = JSON.parse(readFileSync6(path9.join(src, "system.json"), "utf8"));
  if (sys.id !== m.system.id || sys.name !== m.system.name)
    return rej("IMPORT_MANIFEST", `清单里的设计系统 ${m.system.id}「${m.system.name}」和 source/system.json 不一致`, "manifest.json", "/system");
  for (const sub of ["components", "patterns"]) {
    const actual = itemsOf(src, sub), listed = [...m[sub]].sort();
    if (JSON.stringify(actual) !== JSON.stringify(listed)) {
      const miss = actual.filter((x) => !listed.includes(x)), extra = listed.filter((x) => !actual.includes(x));
      return rej("IMPORT_MANIFEST", `清单的 ${sub} 和文件不一致：${[...miss.map((x) => `多出文件 ${x}`), ...extra.map((x) => `缺少文件 ${x}`)].join("；")}`, "manifest.json", `/${sub}`);
    }
  }
  const v = validateSource(src);
  const hard = v.errors.filter((i) => REJECT_CODES.has(i.code));
  if (hard.length)
    return { ok: false, manifest: m, validation: v, rejected: hard.map((i) => ({ ...i, code: "IMPORT_INVALID", message: `${i.code}：${i.message}` })) };
  return { ok: true, manifest: m, rejected: [], validation: v };
}
var PACKAGE_FORMAT = "octo-dsimport/1", REPORT_FILE = "导入报告.md", REJECT_CODES, contentHash = (sourceDir) => `sha256:${sourceHash(sourceDir).slice(7, 23)}`, itemsOf = (sourceDir, sub) => {
  const s = loadSource(sourceDir);
  return (sub === "components" ? s.components : s.patterns).map((x) => `${x.data.category}/${x.data.id}`).sort();
};
var init_package = __esm(() => {
  init_io();
  init_schemas();
  init_validate();
  init_write();
  REJECT_CODES = new Set(["SCHEMA_INVALID", "ID_DUPLICATE", "ID_FORMAT", "REF_TOKEN_MISSING", "REF_CYCLE", "REF_TYPE", "REF_COMPONENT_MISSING", "REF_PROP_VALUE", "INDEX_MISMATCH"]);
});

// src/store/store.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import { createHash as createHash2 } from "node:crypto";
import { cpSync as cpSync2, existsSync as existsSync7, mkdtempSync as mkdtempSync2, readdirSync as readdirSync6, readFileSync as readFileSync7, renameSync as renameSync3, rmSync as rmSync4, statSync as statSync4 } from "node:fs";
import os3 from "node:os";
import path10 from "node:path";

class Store {
  root;
  role;
  by;
  options;
  hooks = {};
  constructor(root, role, by = role, options = {}) {
    this.root = root;
    this.role = role;
    this.by = by;
    this.options = options;
  }
  dir(id) {
    if (!/^[a-z][a-z0-9-]*$/.test(id))
      throw new DsError("ID_FORMAT", `设计系统 id 不合法：${id}`);
    return path10.join(this.root, id);
  }
  need(role) {
    if (this.role !== role)
      throw new DsError("ROLE_FORBIDDEN", `这个操作只能由${role === "octo" ? " Octo" : "管理后台"}服务执行`, 403);
  }
  sysLock = (id) => path10.join(this.dir(id), ".lock");
  storeLock = () => path10.join(this.root, ".lock");
  withSystem(id, fn) {
    const lock = this.sysLock(id);
    return inStoreTransaction({ root: this.root, by: this.by, role: this.role, system: id }, () => queued(`sys:${this.root}:${id}`, () => withLock(lock, this.role, fn)));
  }
  withStore(fn) {
    return inStoreTransaction({ root: this.root, by: this.by, role: this.role }, () => queued(`store:${this.root}`, () => withLock(this.storeLock(), this.role, fn)));
  }
  registry() {
    return readJson2(path10.join(this.root, "registry.json"), { $schema: "octo-ds-registry/1", default: null, systems: {} });
  }
  draft(id) {
    return readJson2(path10.join(this.dir(id), "draft.json"), { $schema: "octo-ds-draft/1", revision: 0, baseRelease: null, changes: [], needsFix: {}, pending: [] });
  }
  pointer(id) {
    const p = path10.join(this.dir(id), "pointer.json");
    return existsSync7(p) ? readJson2(p) : undefined;
  }
  releaseIds(id) {
    const d = path10.join(this.dir(id), "releases");
    return existsSync7(d) ? readdirSync6(d).filter((r) => /^r\d+$/.test(r) && existsSync7(path10.join(d, r, "release.json"))).sort((a, b) => ridNum(a) - ridNum(b)) : [];
  }
  release(id, rid) {
    return readJson2(path10.join(this.dir(id), "releases", rid, "release.json"));
  }
  sourceDir(id) {
    return path10.join(this.dir(id), "source");
  }
  listSystems() {
    const reg = this.registry();
    return Object.entries(reg.systems).map(([id, e]) => {
      const cur = this.pointer(id)?.current;
      const hash = existsSync7(this.sourceDir(id)) ? sourceHash(this.sourceDir(id)) : null;
      return { id, ...e, default: reg.default === id, current: cur ?? null, version: cur ? this.release(id, cur).version : null, revision: this.draft(id).revision, unpublished: !cur || this.release(id, cur).sourceHash !== hash };
    });
  }
  getSystem(id) {
    const e = this.registry().systems[id];
    if (!e)
      throw new DsError("NOT_FOUND", `没有设计系统 ${id}`, 404);
    const d = this.draft(id);
    return { id, ...e, draft: { revision: d.revision, baseRelease: d.baseRelease, needsFix: d.needsFix, pending: d.pending, changes: d.changes.slice(-50) }, pointer: this.pointer(id) ?? null, releases: this.releaseIds(id).map((r) => {
      const m = this.release(id, r);
      return { releaseId: r, version: m.version, note: m.note, publishedAt: m.publishedAt, publishedBy: m.publishedBy };
    }) };
  }
  locate(id, kind, key) {
    const src = this.sourceDir(id);
    switch (kind) {
      case "system":
        return "system.json";
      case "tokens":
        return "tokens.json";
      case "styles":
        return "styles/base.json";
      case "index": {
        if (key !== "components" && key !== "patterns")
          throw new DsError("SCHEMA_INVALID", "index 的 key 只能是 components 或 patterns");
        return `${key}/index.json`;
      }
      case "guide": {
        const g = readJson2(path10.join(src, "guides/index.json"), { docs: [] });
        const doc = g.docs.find((d) => d.id === key);
        return doc ? `guides/${doc.file}` : undefined;
      }
      case "component":
      case "pattern": {
        const sub = kind === "component" ? "components" : "patterns";
        const base = path10.join(src, sub);
        if (!existsSync7(base))
          return;
        for (const cat of readdirSync6(base).sort()) {
          const f = path10.join(base, cat, key, `${kind}.json`);
          if (statSync4(path10.join(base, cat)).isDirectory() && existsSync7(f))
            return `${sub}/${cat}/${key}/${kind}.json`;
        }
        return;
      }
    }
  }
  getSource(id, kind, key) {
    const rel = this.locate(id, kind, key);
    if (!rel || !existsSync7(path10.join(this.sourceDir(id), rel)))
      throw new DsError("NOT_FOUND", `草稿里没有 ${kind}${key ? `/${key}` : ""}`, 404);
    const raw = readFileSync7(path10.join(this.sourceDir(id), rel), "utf8");
    return { kind, key, file: rel, revision: this.draft(id).revision, content: rel.endsWith(".json") ? JSON.parse(raw) : raw };
  }
  plan(id, kind, key, content) {
    const existing = this.locate(id, kind, key);
    const files = {};
    const remove = [];
    const json2 = (v) => JSON.stringify(v, null, 2) + `
`;
    if (kind === "guide") {
      if (!existing)
        throw new DsError("NOT_FOUND", `没有文字规范 ${key}；新增文字规范请先改 guides/index.json`, 404);
      if (typeof content !== "string")
        throw new DsError("SCHEMA_INVALID", "文字规范内容必须是 Markdown 文本");
      files[existing] = content;
      return { files, remove, created: false, target: { type: "guide", id: key } };
    }
    if (typeof content !== "object" || !content)
      throw new DsError("SCHEMA_INVALID", "内容必须是 JSON 对象");
    const c = content;
    if (kind === "component" || kind === "pattern") {
      if (c.id !== key)
        throw new DsError("ID_FORMAT", `内容里的 id（${c.id}）和路径里的 ${key} 不一致`);
      if (!c.category)
        throw new DsError("SCHEMA_INVALID", "缺少 category");
      const sub = kind === "component" ? "components" : "patterns";
      const rel = `${sub}/${c.category}/${key}/${kind}.json`;
      files[rel] = json2(content);
      if (existing && existing !== rel)
        remove.push(existing);
      const idxRel = `${sub}/index.json`;
      const idx = readJson2(path10.join(this.sourceDir(id), idxRel), { $schema: "octo-index/1", categories: [] });
      const inCat = idx.categories.find((x) => x.items.includes(key));
      if (!inCat || inCat.id !== c.category) {
        if (inCat)
          inCat.items = inCat.items.filter((x) => x !== key);
        let cat = idx.categories.find((x) => x.id === c.category);
        if (!cat)
          idx.categories.push(cat = { id: c.category, label: c.category, order: idx.categories.length + 1, items: [] });
        cat.items.push(key);
        idx.categories = idx.categories.filter((x) => x.items.length);
        files[idxRel] = json2(idx);
      }
      return { files, remove, created: !existing, target: { type: kind, uid: c.uid, id: key } };
    }
    files[existing] = json2(content);
    return { files, remove, created: false, target: { type: kind === "index" ? "index" : kind, id: key } };
  }
  validate(id, candidate) {
    if (!candidate)
      return validateSource(this.sourceDir(id));
    const p = this.plan(id, candidate.kind, candidate.key, candidate.content);
    const tmp = mkdtempSync2(path10.join(os3.tmpdir(), "dskit-cand-"));
    try {
      cpSync2(this.sourceDir(id), tmp, { recursive: true });
      for (const r of p.remove)
        rmSync4(path10.join(tmp, r), { force: true });
      for (const [rel, c] of Object.entries(p.files))
        writeAtomic(path10.join(tmp, rel), c);
      return validateSource(tmp);
    } finally {
      rmSync4(tmp, { recursive: true, force: true });
    }
  }
  async putSource(id, kind, key, content, expectedRevision, summary) {
    this.need("octo");
    return this.withSystem(id, () => this.writeSource(id, kind, key, content, expectedRevision, summary));
  }
  async putBatch(id, edits, expectedRevision) {
    this.need("octo");
    if (!edits.length)
      throw new DsError("SCHEMA_INVALID", "没有要保存的修改");
    return this.withSystem(id, () => {
      const draft = this.draft(id);
      if (draft.revision !== expectedRevision)
        throw new DsError("REVISION_CONFLICT", `草稿已被修改（当前修订号 ${draft.revision}，你基于 ${expectedRevision}），请刷新后再改`, 409, { revision: draft.revision });
      const plans = edits.map((e) => {
        if (!this.locate(id, e.kind, e.key) || !existsSync7(path10.join(this.sourceDir(id), this.locate(id, e.kind, e.key))))
          throw new DsError("NOT_FOUND", `草稿里没有 ${e.kind}${e.key ? `/${e.key}` : ""}，批量保存只能改已有内容`, 404);
        const p = this.plan(id, e.kind, e.key, e.content);
        if (p.remove.length || Object.keys(p.files).some((f) => f.endsWith("index.json")))
          throw new DsError("SCHEMA_INVALID", `${e.key ?? e.kind}：批量保存不能改分类`, 400);
        return { e, p };
      });
      const seen = new Set;
      for (const { p } of plans)
        for (const f of Object.keys(p.files)) {
          if (seen.has(f))
            throw new DsError("SCHEMA_INVALID", `同一个文件改了两次：${f}`);
          seen.add(f);
        }
      const tmp = mkdtempSync2(path10.join(os3.tmpdir(), "dskit-batch-"));
      let result;
      try {
        cpSync2(this.sourceDir(id), tmp, { recursive: true });
        for (const { p } of plans)
          for (const [rel, c] of Object.entries(p.files))
            writeAtomic(path10.join(tmp, rel), c);
        result = validateSource(tmp);
      } finally {
        rmSync4(tmp, { recursive: true, force: true });
      }
      const sig = (i) => `${i.file}|${i.code}|${i.path}|${i.message}`;
      const before = new Set(validateSource(this.sourceDir(id)).errors.map(sig));
      const added = result.errors.filter((i) => !before.has(sig(i)));
      if (added.length)
        return { ...result, ok: false, errors: added, written: false, revision: draft.revision };
      for (const { p } of plans)
        for (const [rel, c] of Object.entries(p.files))
          writeAtomic(path10.join(this.sourceDir(id), rel), c);
      const rev = draft.revision + 1;
      draft.revision = rev;
      const at = now();
      for (const { e, p } of plans)
        draft.changes.push({ rev, at, by: this.by, kind: "update", target: p.target, summary: e.summary ?? `修改 ${e.kind}${e.key ? ` ${e.key}` : ""}` });
      draft.needsFix = needsFixOf(this.sourceDir(id), result.errors);
      writeJson(path10.join(this.dir(id), "draft.json"), draft);
      return { ...result, written: true, revision: rev };
    });
  }
  changesSince(id) {
    const last = this.lastPublishedRevision(id) ?? -1;
    return this.draft(id).changes.filter((c) => c.rev > last);
  }
  writeSource(id, kind, key, content, expectedRevision, summary, acceptedId) {
    const draft = this.draft(id);
    if (draft.revision !== expectedRevision)
      throw new DsError("REVISION_CONFLICT", `草稿已被修改（当前修订号 ${draft.revision}，你基于 ${expectedRevision}），请重新读取后再改`, 409, { revision: draft.revision });
    const result = this.validate(id, { kind, key, content });
    const sig = (i) => `${i.file}|${i.code}|${i.path}|${i.message}`;
    const before = new Set(validateSource(this.sourceDir(id)).errors.map(sig));
    const added = result.errors.filter((i) => !before.has(sig(i)));
    if (added.length)
      return { ...result, ok: false, errors: added, written: false, revision: draft.revision };
    const p = this.plan(id, kind, key, content);
    for (const r of p.remove)
      rmSync4(path10.join(this.sourceDir(id), r), { force: true });
    for (const [rel, c] of Object.entries(p.files))
      writeAtomic(path10.join(this.sourceDir(id), rel), c);
    const rev = draft.revision + 1;
    draft.revision = rev;
    draft.changes.push({ rev, at: now(), by: this.by, kind: acceptedId ? "accept" : p.created ? "create" : "update", target: p.target, summary: summary ?? `${p.created ? "新增" : "修改"} ${kind}${key ? ` ${key}` : ""}` });
    if (acceptedId)
      draft.pending = draft.pending.filter((p2) => p2.id !== acceptedId);
    draft.needsFix = needsFixOf(this.sourceDir(id), result.errors);
    writeJson(path10.join(this.dir(id), "draft.json"), draft);
    return { ...result, written: true, revision: rev };
  }
  rewrite(id, expectedRevision, mutate, change) {
    const draft = this.draft(id);
    if (draft.revision !== expectedRevision)
      throw new DsError("REVISION_CONFLICT", `草稿已被修改（当前修订号 ${draft.revision}，你基于 ${expectedRevision}），请重新读取后再改`, 409, { revision: draft.revision });
    const tmp = path10.join(this.dir(id), `.rewrite-${process.pid}-${Date.now().toString(36)}`);
    const old = `${tmp}-old`;
    try {
      cpSync2(this.sourceDir(id), tmp, { recursive: true });
      mutate(tmp);
      const result = validateSource(tmp);
      const sig = (i) => `${i.file}|${i.code}|${i.path}|${i.message}`;
      const before = new Set(validateSource(this.sourceDir(id)).errors.map(sig));
      const added = result.errors.filter((i) => !before.has(sig(i)));
      if (added.length)
        return { ...result, ok: false, errors: added, written: false, revision: draft.revision };
      renameSync3(this.sourceDir(id), old);
      renameSync3(tmp, this.sourceDir(id));
      const rev = draft.revision + 1;
      draft.revision = rev;
      draft.changes.push({ rev, at: now(), by: this.by, ...change });
      draft.needsFix = needsFixOf(this.sourceDir(id), result.errors);
      writeJson(path10.join(this.dir(id), "draft.json"), draft);
      return { ...result, written: true, revision: rev };
    } finally {
      rmSync4(tmp, { recursive: true, force: true });
      rmSync4(old, { recursive: true, force: true });
    }
  }
  lastVersion(id) {
    return this.releaseIds(id).map((r) => this.release(id, r).version).sort(cmpVer).pop();
  }
  sourceFiles(dir, exts) {
    const out = [];
    const walk3 = (d) => {
      for (const e of readdirSync6(path10.join(dir, d), { withFileTypes: true })) {
        const r = d ? `${d}/${e.name}` : e.name;
        if (e.isDirectory())
          walk3(r);
        else if (exts.some((x) => e.name.endsWith(x)))
          out.push(r);
      }
    };
    walk3("");
    return out;
  }
  async renameToken(id, from, to, expectedRevision) {
    this.need("octo");
    if (!/^[a-z][a-z0-9-]*$/.test(to))
      throw new DsError("ID_FORMAT", `新名 ${to} 只能用小写字母、数字和连字符，以字母开头`);
    return this.withSystem(id, () => {
      const doc = this.getSource(id, "tokens").content;
      if (!doc.tokens[from])
        throw new DsError("NOT_FOUND", `没有 Token ${from}`, 404);
      if (doc.tokens[to])
        throw new DsError("ID_DUPLICATE", `已经有 Token ${to}`, 409);
      const subs = typeof doc.tokens[from].$value === "string" ? [] : Object.keys(doc.tokens[from].$value).map((k) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()));
      const esc = (x) => x.replace(/[-]/g, "\\-");
      const cssVar = (text) => subs.reduce((t, k) => t.replace(new RegExp(`--${esc(from)}-${esc(k)}(?![\\w-])`, "g"), `--${to}-${k}`), text.replace(new RegExp(`--${esc(from)}(?![\\w-])`, "g"), `--${to}`));
      const ref = (text) => text.replace(new RegExp(`\\{${esc(from)}\\}`, "g"), `{${to}}`);
      return this.rewrite(id, expectedRevision, (dir) => {
        const tokens = Object.fromEntries(Object.entries(doc.tokens).map(([n, t]) => [n === from ? to : n, JSON.parse(ref(JSON.stringify(t)))]));
        const aliases = Object.fromEntries(Object.entries(doc.aliases ?? {}).filter(([o]) => o !== to).map(([o, a]) => [o, a.to === from ? { ...a, to } : a]));
        aliases[from] = { to, until: aliasUntil(this.lastVersion(id)), at: now() };
        writeAtomic(path10.join(dir, "tokens.json"), JSON.stringify({ ...doc, tokens, aliases }, null, 2) + `
`);
        for (const rel of this.sourceFiles(dir, [".json", ".md"])) {
          if (rel === "tokens.json")
            continue;
          const text = readFileSync7(path10.join(dir, rel), "utf8");
          const next = ref(cssVar(text));
          if (next !== text)
            writeAtomic(path10.join(dir, rel), next);
        }
      }, { kind: "rename", target: { type: "token", uid: doc.tokens[from].uid, id: to }, summary: `Token 改名：${from} → ${to}（旧名保留到 ${aliasUntil(this.lastVersion(id))} 之前）` });
    });
  }
  async renameComponentClass(id, componentId, from, to, expectedRevision) {
    this.need("octo");
    if (!/^[a-z][a-z0-9-]*$/.test(to))
      throw new DsError("ID_FORMAT", `新类名 ${to} 只能用小写字母、数字和连字符，以字母开头`);
    return this.withSystem(id, () => {
      const comp = this.getSource(id, "component", componentId);
      const c = comp.content;
      const has = (rules, cls2) => rules.some((r) => new RegExp(`\\.${cls2.replace(/[-]/g, "\\-")}(?![\\w-])`).test(r.selector));
      if (!has(c.styles.rules, from))
        throw new DsError("NOT_FOUND", `组件 ${componentId} 的样式里没有类 ${from}`, 404);
      const src = loadSource(this.sourceDir(id));
      const users = [...src.components.filter((x) => x.data.id !== componentId && has(x.data.styles.rules, to)).map((x) => `组件 ${x.data.id}`), ...has(src.styles?.rules ?? [], to) ? ["基础样式"] : [], ...has(c.styles.rules, to) ? [`组件 ${componentId} 自己`] : []];
      if (users.length)
        throw new DsError("ID_DUPLICATE", `类名 ${to} 已被 ${users.join("、")} 使用`, 409);
      const until = aliasUntil(this.lastVersion(id));
      return this.rewrite(id, expectedRevision, (dir) => {
        const keep = { docs: c.docs, name: c.name, enName: c.enName, id: c.id, category: c.category, uid: c.uid };
        const pixso = c.design?.pixso;
        const next = { ...renameClassIn(c, from, to), ...keep };
        if (pixso)
          next.design = { ...next.design, pixso: { ...renameClassIn(pixso, from, to), url: pixso.url, fileKey: pixso.fileKey, nodeId: pixso.nodeId, ...pixso.identityClass ? { identityClass: pixso.identityClass === from ? to : pixso.identityClass } : {} } };
        next.aliases = [...(c.aliases ?? []).filter((a) => a.from !== to).map((a) => a.to === from ? { ...a, to } : a), { from, to, until, at: now() }];
        writeAtomic(path10.join(dir, comp.file), JSON.stringify(next, null, 2) + `
`);
        for (const p of src.patterns) {
          const layout = renameClassIn(p.data.layout, from, to);
          if (JSON.stringify(layout) !== JSON.stringify(p.data.layout))
            writeAtomic(path10.join(dir, p.file), JSON.stringify({ ...p.data, layout }, null, 2) + `
`);
        }
      }, { kind: "rename", target: { type: "component", uid: c.uid, id: componentId }, summary: `组件 ${c.name} ${c.enName} 类名改名：${from} → ${to}（旧类名保留到 ${until} 之前）` });
    });
  }
  async setComponentStatus(id, componentId, status, expectedRevision) {
    this.need("octo");
    return this.withSystem(id, () => {
      const comp = this.getSource(id, "component", componentId);
      const c = comp.content;
      if (c.status === status)
        return { ok: true, errors: [], warnings: [], written: false, revision: this.draft(id).revision, unchanged: true };
      return this.rewrite(id, expectedRevision, (dir) => writeAtomic(path10.join(dir, comp.file), JSON.stringify({ ...c, status }, null, 2) + `
`), status === "deprecated" ? { kind: "deprecate", target: { type: "component", uid: c.uid, id: componentId }, summary: `停用组件 ${c.name} ${c.enName}（样式保留，旧页面不受影响；Agent 不再使用）` } : { kind: "update", target: { type: "component", uid: c.uid, id: componentId }, summary: `恢复组件 ${c.name} ${c.enName}` });
    });
  }
  deprecationPublished(id, componentId) {
    const cur = this.pointer(id)?.current;
    if (!cur)
      return true;
    const f = path10.join(this.dir(id), "releases", cur, "site", "components", "index.json");
    if (!existsSync7(f))
      return false;
    const ix = readJson2(f, { items: [] });
    const item = ix.items.find((x) => x.split("/")[1] === componentId);
    if (!item)
      return true;
    return readJson2(path10.join(this.dir(id), "releases", cur, "site", "components", item), {}).status === "deprecated";
  }
  async deleteComponent(id, componentId, expectedRevision) {
    this.need("octo");
    return this.withSystem(id, () => {
      const comp = this.getSource(id, "component", componentId);
      const c = comp.content;
      if (c.status !== "deprecated")
        throw new DsError("DELETE_NEEDS_DEPRECATE", `组件 ${c.name} 还在使用中：先停用并发布，下一个主版本再删除`, 409);
      if (!this.deprecationPublished(id, componentId))
        throw new DsError("DELETE_NEEDS_DEPRECATE", `组件 ${c.name} 的停用还没有发布：先发布一次，再删除`, 409);
      const src = loadSource(this.sourceDir(id));
      const usedBy = src.patterns.filter((p) => JSON.stringify(p.data.layout).includes(`"component":"${componentId}"`)).map((p) => p.data.name);
      if (usedBy.length)
        throw new DsError("DELETE_IN_USE", `组件 ${c.name} 还被页面骨架使用：${usedBy.join("、")}`, 409);
      return this.rewrite(id, expectedRevision, (dir) => {
        rmSync4(path10.join(dir, path10.dirname(comp.file)), { recursive: true, force: true });
        const idxFile = path10.join(dir, "components/index.json");
        const idx = readJson2(idxFile, { categories: [] });
        idx.categories.forEach((x) => x.items = x.items.filter((i) => i !== componentId));
        idx.categories = idx.categories.filter((x) => x.items.length);
        writeAtomic(idxFile, JSON.stringify(idx, null, 2) + `
`);
      }, { kind: "delete", target: { type: "component", uid: c.uid, id: componentId }, summary: `删除组件 ${c.name} ${c.enName}` });
    });
  }
  candidateOf(id, kind, key, content) {
    if (kind !== "token")
      return { kind, key, content };
    const tokens = structuredClone(this.getSource(id, "tokens").content);
    if (content === null)
      delete tokens.tokens[key];
    else
      tokens.tokens[key] = content;
    return { kind: "tokens", content: tokens };
  }
  pendingBase(id, kind, key) {
    if (kind === "token")
      return this.getSource(id, "tokens").content.tokens[key];
    return this.locate(id, kind, key) ? this.getSource(id, kind, key).content : undefined;
  }
  componentExists(id, key) {
    return loadSource(this.sourceDir(id)).components.some((c) => c.data.id === key);
  }
  async renderComponent(id, key, candidate) {
    const source = loadSource(this.sourceDir(id));
    const entry = source.components.find((c) => c.data.id === key);
    const one = candidate ? { file: entry?.file ?? `components/${candidate.category}/${candidate.id}/component.json`, data: candidate } : undefined;
    const only = { ...source, components: one ? [one] : source.components.filter((c) => c.data.id === key) };
    return this.options.render ? this.options.render(only) : renderChecks(only, only.components.map((c) => c.data));
  }
  async propose(id, p) {
    this.need("octo");
    return this.withSystem(id, async () => {
      const c = this.candidateOf(id, p.kind, p.key, p.content);
      const result = this.validate(id, c);
      const sig = (i) => `${i.file}|${i.code}|${i.path}|${i.message}`;
      const before = new Set(validateSource(this.sourceDir(id)).errors.map(sig));
      const added = result.errors.filter((i) => !before.has(sig(i)));
      if (added.length)
        return { ok: false, queued: false, errors: added, warnings: result.warnings };
      if (p.kind === "component") {
        const after = await this.renderComponent(id, p.key, p.content);
        const skipped = after.filter((i) => i.code === "RENDER_SKIPPED");
        const errs = after.filter((i) => i.level === "error");
        const old = errs.length && this.componentExists(id, p.key) ? new Set((await this.renderComponent(id, p.key)).map((i) => i.message)) : new Set;
        const fresh = errs.filter((i) => !old.has(i.message));
        if (fresh.length)
          return { ok: false, queued: false, errors: fresh, warnings: result.warnings };
        result.warnings.push(...skipped);
      }
      const draft = this.draft(id);
      const item = { id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, by: this.by, at: now(), kind: p.kind, key: p.key, summary: p.summary, content: p.content, baseRevision: draft.revision, baseHash: entryHash(this.pendingBase(id, p.kind, p.key)) };
      draft.pending.push(item);
      writeJson(path10.join(this.dir(id), "draft.json"), draft);
      return { ok: true, queued: true, pendingId: item.id, errors: [], warnings: result.warnings };
    });
  }
  pendingList(id) {
    return this.draft(id).pending;
  }
  pendingDiff(id, pendingId, max = 50) {
    const item = this.draft(id).pending.find((x) => x.id === pendingId);
    if (!item)
      throw new DsError("NOT_FOUND", `没有待确认的修改 ${pendingId}`, 404);
    const before = this.pendingBase(id, item.kind, item.key);
    const changes = typeof item.content === "string" || typeof before === "string" ? before === item.content ? [] : [{ path: "文本", before, after: item.content }] : diffPaths(before, item.content, max);
    const stale = item.baseHash !== undefined ? item.baseHash !== entryHash(before) : item.baseRevision !== this.draft(id).revision;
    return { id: item.id, by: item.by, at: item.at, kind: item.kind, key: item.key, summary: item.summary, isNew: before === undefined, isDelete: item.content === null, stale, changes };
  }
  async acceptPending(id, pendingId) {
    this.need("octo");
    return this.withSystem(id, () => {
      const draft = this.draft(id);
      const item = draft.pending.find((x) => x.id === pendingId);
      if (!item)
        throw new DsError("NOT_FOUND", `没有待确认的修改 ${pendingId}`, 404);
      const unchanged = item.baseHash !== undefined ? item.baseHash === entryHash(this.pendingBase(id, item.kind, item.key)) : item.baseRevision === draft.revision;
      if (!unchanged)
        throw new DsError("REVISION_CONFLICT", `「${item.key}」在提案提交后已被修改，未覆盖当前内容。请让 Agent 重新读取草稿并提交修改`, 409, { pendingId, baseRevision: item.baseRevision, revision: draft.revision });
      const c = this.candidateOf(id, item.kind, item.key, item.content);
      return this.writeSource(id, c.kind, c.key, c.content, draft.revision, `接受 Agent 的修改：${item.summary}`, pendingId);
    });
  }
  async rejectPending(id, pendingId) {
    this.need("octo");
    return this.withSystem(id, () => {
      const d = this.draft(id);
      if (!d.pending.some((x) => x.id === pendingId))
        throw new DsError("NOT_FOUND", `没有待确认的修改 ${pendingId}`, 404);
      d.pending = d.pending.filter((x) => x.id !== pendingId);
      writeJson(path10.join(this.dir(id), "draft.json"), d);
      return { ok: true };
    });
  }
  async preview(id, only) {
    this.need("octo");
    return this.withSystem(id, () => {
      const r = validateSource(this.sourceDir(id));
      if (r.errors.some((i) => REJECT_CODES.has(i.code)))
        return { ...r, built: false };
      let b;
      try {
        b = build(loadSource(this.sourceDir(id)), { version: "0.0.0-preview", only });
      } catch (e) {
        return { ...r, ok: false, built: false, buildError: e.message };
      }
      const w = writeTree(path10.join(this.dir(id), "preview"), b.files, { prune: !only });
      return { ...r, built: true, stats: b.stats, written: w.written.length, unchanged: w.unchanged, removed: w.removed.length };
    });
  }
  nextVersion(id) {
    return this.suggestVersion(id, this.draft(id));
  }
  suggestVersion(id, draft) {
    const last = this.releaseIds(id).map((r) => this.release(id, r).version).sort(cmpVer).pop();
    if (!last)
      return "1.0.0";
    const since = draft.changes.filter((c) => c.rev > (this.lastPublishedRevision(id) ?? -1));
    const [M, m, p] = SEMVER2.exec(last).slice(1).map(Number);
    if (since.some((c) => c.kind === "delete" || c.kind === "rename"))
      return `${M + 1}.0.0`;
    return `${M}.${m + 1}.0`;
  }
  lastPublishedRevision(id) {
    const ids = this.releaseIds(id);
    return ids.length ? this.release(id, ids[ids.length - 1]).stats.draftRevision : undefined;
  }
  async publish(id, opts) {
    this.need("octo");
    if (!opts.note?.trim())
      throw new DsError("PUBLISH_INVALID", "发布说明不能为空");
    return this.withSystem(id, async () => {
      const srcDir = this.sourceDir(id);
      const v = validateSource(srcDir);
      if (!v.ok)
        throw new DsError("PUBLISH_INVALID", `草稿有 ${v.errors.length} 个错误，不能发布`, 422, v);
      const hash = sourceHash(srcDir);
      const ptr = this.pointer(id);
      if (ptr && this.release(id, ptr.current).sourceHash === hash && !opts.allowUnchanged)
        throw new DsError("PUBLISH_UNCHANGED", `草稿和当前版本 ${ptr.current} 完全相同，没有需要发布的修改`, 409);
      const draft = this.draft(id);
      const ids = this.releaseIds(id);
      const rid = `r${(ids.length ? ridNum(ids[ids.length - 1]) : 0) + 1}`;
      const latest = ids.map((r) => this.release(id, r).version).sort(cmpVer).pop();
      const version = opts.version ?? this.suggestVersion(id, draft);
      if (!SEMVER2.test(version))
        throw new DsError("PUBLISH_VERSION", `版本号 ${version} 不是 x.y.z 格式`);
      if (latest && cmpVer(version, latest) <= 0)
        throw new DsError("PUBLISH_VERSION", `版本号 ${version} 必须大于已发布的 ${latest}`);
      const snap = mkdtempSync2(path10.join(os3.tmpdir(), "dskit-snap-"));
      const relDir = path10.join(this.dir(id), "releases");
      const building = path10.join(relDir, `${rid}.building`);
      try {
        cpSync2(srcDir, snap, { recursive: true });
        const source = loadSource(snap);
        let rendered;
        try {
          rendered = await (this.options.render ? this.options.render(source) : renderChecks(source, source.components.map((c) => c.data)));
        } catch (e) {
          throw new DsError("PUBLISH_RENDER_FAILED", `浏览器渲染检查失败，没有发布：${e.message}`, 422);
        }
        if (rendered.some((i) => i.code === "RENDER_SKIPPED"))
          throw new DsError("PUBLISH_RENDER_UNAVAILABLE", "浏览器渲染检查未执行，不能发布。请检查 Octo 离屏浏览器，命令行环境请安装 Playwright Chromium 或设置 DS_KIT_CHROMIUM", 422, rendered);
        if (rendered.some((i) => i.level === "error"))
          throw new DsError("PUBLISH_RENDER_FAILED", `组件渲染检查不通过，没有发布：${rendered.filter((i) => i.level === "error").slice(0, 5).map((i) => `${i.file}：${i.message}`).join("；")}`, 422, rendered);
        const b = build(source, { version });
        rmSync4(building, { recursive: true, force: true });
        writeTree(building, b.files);
        const check = agentSelfCheck(building);
        if (!check.ok)
          throw new DsError("PUBLISH_CHECK_FAILED", "Agent 包自检没通过，没有发布", 422, check);
        const since = draft.changes.filter((c) => c.rev > (this.lastPublishedRevision(id) ?? -1));
        const manifest = releaseManifest({
          systemId: id,
          releaseId: rid,
          version,
          note: opts.note.trim(),
          publishedAt: now(),
          publishedBy: this.by,
          sourceHash: hash,
          stats: { ...b.stats, draftRevision: draft.revision },
          checks: { ok: true, validate: { errors: 0, warnings: v.warnings.length }, render: { ok: true, components: source.components.length, combos: source.components.reduce((n, c) => n + expand(c.data).length, 0), warnings: rendered }, agentCheck: check.summary },
          changes: since
        });
        writeJson(path10.join(building, "release.json"), manifest);
        this.hooks.beforeRename?.(building);
        renameSync3(building, path10.join(relDir, rid));
      } catch (e) {
        rmSync4(building, { recursive: true, force: true });
        if (e instanceof DsError)
          throw e;
        throw new DsError("PUBLISH_BUILD_FAILED", `构建失败：${e.message}`, 500);
      } finally {
        rmSync4(snap, { recursive: true, force: true });
      }
      this.hooks.beforePointer?.();
      this.movePointer(id, rid, "publish");
      draft.baseRelease = rid;
      writeJson(path10.join(this.dir(id), "draft.json"), draft);
      await this.withStore(() => {
        const reg = this.registry();
        if (reg.systems[id])
          Object.assign(reg.systems[id], { status: reg.systems[id].status === "disabled" ? "disabled" : "published", current: rid });
        writeJson(path10.join(this.root, "registry.json"), reg);
      });
      return { ok: true, releaseId: rid, version, warnings: v.warnings };
    });
  }
  movePointer(id, to, reason) {
    const ptr = this.pointer(id);
    const at = now();
    const next = { $schema: "octo-ds-pointer/1", current: to, movedAt: at, movedBy: this.by, history: [...ptr?.history ?? [], { from: ptr?.current ?? null, to, at, by: this.by, reason }] };
    writeJson(path10.join(this.dir(id), "pointer.json"), next);
  }
  async rollback(id, releaseId) {
    this.need("octo");
    return this.withSystem(id, async () => {
      if (!this.releaseIds(id).includes(releaseId))
        throw new DsError("NOT_FOUND", `没有发布版本 ${releaseId}`, 404);
      if (this.pointer(id)?.current === releaseId)
        return { ok: true, releaseId, unchanged: true };
      this.movePointer(id, releaseId, "rollback");
      await this.withStore(() => {
        const reg = this.registry();
        if (reg.systems[id])
          reg.systems[id].current = releaseId;
        writeJson(path10.join(this.root, "registry.json"), reg);
      });
      return { ok: true, releaseId };
    });
  }
  async resolve(session, system) {
    this.need("octo");
    const ptr = this.pointer(system);
    if (!ptr)
      throw new DsError("NOT_PUBLISHED", `设计系统 ${system} 还没有发布`, 404);
    const latest = ptr.current;
    const has = (rid) => existsSync7(path10.join(this.dir(system), "releases", rid, "release.json"));
    let releaseId = latest;
    let bound = false;
    try {
      releaseId = await this.withStore(() => {
        const file = path10.join(this.root, "bindings.json");
        const b = readJson2(file, { $schema: "octo-ds-bindings/1", sessions: {} });
        const cur = b.sessions[session]?.[system];
        if (cur && has(cur.releaseId))
          return cur.releaseId;
        (b.sessions[session] ??= {})[system] = { releaseId: latest, boundAt: now(), ...cur ? { upgradedFrom: cur.releaseId } : {} };
        writeJson(file, b);
        bound = true;
        return latest;
      });
    } catch (e) {
      console.warn(`[ds-store] 记录会话绑定失败，本次按最新版本 ${latest} 使用：${e.message}`);
    }
    return { releaseId, root: path10.join(this.dir(system), "releases", releaseId, "agent"), latest, latestNote: this.release(system, latest).note, bound };
  }
  async upgrade(session, system) {
    this.need("octo");
    const ptr = this.pointer(system);
    if (!ptr)
      throw new DsError("NOT_PUBLISHED", `设计系统 ${system} 还没有发布`, 404);
    return this.withStore(() => {
      const file = path10.join(this.root, "bindings.json");
      const b = readJson2(file, { $schema: "octo-ds-bindings/1", sessions: {} });
      const cur = b.sessions[session]?.[system];
      if (cur?.releaseId === ptr.current)
        return { releaseId: ptr.current, upgraded: false };
      (b.sessions[session] ??= {})[system] = { releaseId: ptr.current, boundAt: now(), ...cur ? { upgradedFrom: cur.releaseId } : {} };
      writeJson(file, b);
      return { releaseId: ptr.current, upgraded: true, from: cur?.releaseId ?? null };
    });
  }
  siteFile(id, rid, rel) {
    const r = rid === "current" ? this.pointer(id)?.current : rid;
    if (!r)
      throw new DsError("NOT_PUBLISHED", `设计系统 ${id} 还没有发布`, 404);
    const base = r === "preview" ? path10.join(this.dir(id), "preview", "site") : path10.join(this.dir(id), "releases", r, "site");
    const p = path10.resolve(base, rel);
    if (!p.startsWith(base + path10.sep))
      throw new DsError("NOT_FOUND", "路径不合法", 404);
    if (!existsSync7(p) || !statSync4(p).isFile())
      throw new DsError("NOT_FOUND", `没有文件 ${rel}`, 404);
    return { path: p, immutable: r !== "preview" };
  }
  diffFiles(a, b) {
    const list = (d) => existsSync7(d) ? readdirSync6(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path10.relative(d, path10.join(e.parentPath ?? e.path, e.name))) : [];
    const all = [...new Set([...list(a), ...list(b)])].sort();
    return all.filter((f) => !existsSync7(path10.join(a, f)) || !existsSync7(path10.join(b, f)) || !readFileSync7(path10.join(a, f)).equals(readFileSync7(path10.join(b, f))));
  }
  async importSource(id, from, opts = {}) {
    this.need("admin");
    const result = validateSource(from);
    const hard = result.errors.filter((i) => REJECT_CODES.has(i.code));
    if (hard.length)
      throw new DsError("IMPORT_INVALID", `导入内容有 ${hard.length} 个结构或引用错误，没有导入`, 422, { errors: hard });
    const sys = readJson2(path10.join(from, "system.json"));
    if (sys.id !== id)
      throw new DsError("IMPORT_ID_MISMATCH", `导入内容的 id 是 ${sys.id}，不是 ${id}`);
    return this.withSystem(id, async () => {
      const dir = this.dir(id);
      const exists = existsSync7(this.sourceDir(id));
      const draft = this.draft(id);
      const lastImport = Math.max(0, ...draft.changes.filter((c) => c.kind === "import").map((c) => c.rev));
      const edits = draft.changes.filter((c) => c.rev > lastImport && c.kind !== "import");
      const overwrote = exists && edits.length ? this.diffFiles(this.sourceDir(id), from) : [];
      if (overwrote.length && !opts.confirm)
        throw new DsError("IMPORT_OVERWRITE", `草稿在上次导入后有 ${edits.length} 处修改，导入会覆盖 ${overwrote.length} 个文件；确认后再导入`, 409, { files: overwrote, edits: edits.map((c) => ({ rev: c.rev, by: c.by, summary: c.summary })) });
      const at = now();
      let importId;
      if (opts.pkg) {
        importId = at.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
        let rec = path10.join(dir, "imports", importId);
        for (let n = 2;existsSync7(rec); n++)
          rec = path10.join(dir, "imports", `${importId}-${n}`);
        importId = path10.basename(rec);
        cpSync2(path10.join(opts.pkg.dir, "manifest.json"), path10.join(rec, "manifest.json"));
        cpSync2(path10.join(opts.pkg.dir, REPORT_FILE), path10.join(rec, REPORT_FILE));
        if (existsSync7(path10.join(opts.pkg.dir, "trace")))
          cpSync2(path10.join(opts.pkg.dir, "trace"), path10.join(rec, "trace"), { recursive: true });
        cpSync2(from, path10.join(rec, "source"), { recursive: true });
        writeJson(path10.join(rec, "result.json"), { at, by: this.by, errors: result.errors.length, warnings: result.warnings.length, overwrote });
      }
      const incoming = path10.join(dir, "source.importing");
      rmSync4(incoming, { recursive: true, force: true });
      cpSync2(from, incoming, { recursive: true });
      if (exists) {
        const old = path10.join(dir, "source.old");
        rmSync4(old, { recursive: true, force: true });
        renameSync3(this.sourceDir(id), old);
        renameSync3(incoming, this.sourceDir(id));
        rmSync4(old, { recursive: true, force: true });
      } else
        renameSync3(incoming, this.sourceDir(id));
      draft.revision += 1;
      draft.changes.push({ rev: draft.revision, at, by: this.by, kind: "import", target: { type: "system", id }, summary: `导入${importId ? ` ${importId}` : ""}（${result.errors.length} 个待修复、${result.warnings.length} 个提醒）`, ...overwrote.length ? { overwrote } : {} });
      draft.needsFix = needsFixOf(this.sourceDir(id), result.errors);
      writeJson(path10.join(dir, "draft.json"), draft);
      await this.withStore(() => {
        const reg = this.registry();
        reg.systems[id] = { ...reg.systems[id] ?? { status: "unpublished", current: null, skillName: `${id}-design-system` }, name: opts.name ?? sys.name, lastImport: at };
        if (!reg.default)
          reg.default = id;
        writeJson(path10.join(this.root, "registry.json"), reg);
      });
      return { ok: true, systemId: id, revision: draft.revision, importId: importId ?? null, needsFix: Object.keys(draft.needsFix), errors: result.errors, warnings: result.warnings, overwrote };
    });
  }
  async importPackage(pkgPath, opts = {}) {
    this.need("admin");
    const { dir, cleanup } = openPackage(pkgPath);
    try {
      const c = checkPackage(dir);
      if (!c.ok)
        throw new DsError(c.rejected[0].code, c.rejected[0].message, 422, { rejected: c.rejected });
      return await this.importSource(c.manifest.system.id, path10.join(dir, "source"), { confirm: opts.confirm, name: c.manifest.system.name, pkg: { dir, manifest: c.manifest } });
    } finally {
      cleanup();
    }
  }
  async renderAll(dir) {
    const source = loadSource(dir);
    try {
      return await (this.options.render ? this.options.render(source) : renderChecks(source, source.components.map((c) => c.data)));
    } catch (e) {
      return [{ code: "RENDER_SKIPPED", level: "warning", file: "", path: "", message: `浏览器渲染检查没有完成：${e.message}` }];
    }
  }
  async inspectPackage(pkgPath) {
    this.need("admin");
    const { dir, cleanup } = openPackage(pkgPath);
    try {
      const c = checkPackage(dir);
      const m = c.manifest;
      const rendered = c.ok ? await this.renderAll(path10.join(dir, "source")) : [];
      const errors = [...c.validation?.errors ?? [], ...rendered.filter((i) => i.level === "error")];
      const base = { ok: c.ok, rejected: c.rejected, errors, warnings: [...c.validation?.warnings ?? [], ...rendered.filter((i) => i.level !== "error")], manifest: m ?? null };
      if (!m)
        return { ...base, target: null, stats: null, previewId: null, components: [] };
      const id = m.system.id;
      const src = path10.join(dir, "source");
      const exists = existsSync7(this.sourceDir(id));
      const reg = this.registry().systems[id];
      let overwrite = null;
      let changedFiles = 0;
      if (exists) {
        const draft = this.draft(id);
        const lastImport = Math.max(0, ...draft.changes.filter((x) => x.kind === "import").map((x) => x.rev));
        const edits = draft.changes.filter((x) => x.rev > lastImport && x.kind !== "import");
        const files = this.diffFiles(this.sourceDir(id), src);
        changedFiles = files.length;
        if (edits.length && files.length)
          overwrite = { edits: edits.map((x) => ({ rev: x.rev, by: x.by, summary: x.summary })), files };
      }
      const tokens = readJson2(path10.join(src, "tokens.json"), {});
      const stats = { components: m.components.length, patterns: m.patterns.length, tokens: Object.keys(tokens.tokens ?? {}).length, needsFix: new Set(errors.map((i) => i.file)).size };
      const target = { id, name: m.system.name, exists, status: reg?.status ?? null, version: reg?.current ? this.release(id, reg.current).version : null, changedFiles, overwrite };
      if (!c.ok)
        return { ...base, target, stats, previewId: null, components: [] };
      const previewId = createHash2("sha256").update(String(m.contentHash) + KIT_VERSION).digest("hex").slice(0, 16);
      const pdir = path10.join(this.root, ".inspect", previewId);
      if (!existsSync7(path10.join(pdir, "site", "components", "index.json"))) {
        const b = build(loadSource(src), { version: "0.0.0-preview" });
        writeTree(pdir, b.files);
      }
      const ix = readJson2(path10.join(pdir, "site", "components", "index.json"), { items: [] });
      const components = ix.items.map((rel) => {
        const spec = readJson2(path10.join(pdir, "site", "components", rel), { id: "", name: "", title: "", group: "" });
        const folder = path10.dirname(rel);
        const html = readdirSync6(path10.join(pdir, "site", "components", folder)).find((f) => f.endsWith(".html"));
        return { id: spec.id, name: spec.title, enName: spec.name, group: spec.group, summary: spec.summary ?? "", status: spec.status ?? "stable", preview: html ? `components/${folder}/${html}` : null };
      });
      return { ...base, target, stats, previewId, components };
    } finally {
      cleanup();
    }
  }
  inspectFile(previewId, rel) {
    if (!/^[0-9a-f]{16}$/.test(previewId))
      throw new DsError("NOT_FOUND", "没有这个预览", 404);
    const base = path10.join(this.root, ".inspect", previewId, "site");
    const p = path10.resolve(base, rel);
    if (!p.startsWith(base + path10.sep) || !existsSync7(p) || !statSync4(p).isFile())
      throw new DsError("NOT_FOUND", `预览里没有 ${rel}`, 404);
    return p;
  }
  async updateListing(id, patch) {
    this.need("admin");
    return this.withStore(() => {
      const reg = this.registry();
      const e = reg.systems[id];
      if (!e)
        throw new DsError("NOT_FOUND", `没有设计系统 ${id}`, 404);
      if (patch.name !== undefined) {
        if (!patch.name.trim())
          throw new DsError("SCHEMA_INVALID", "名称不能为空");
        e.name = patch.name.trim().slice(0, 60);
      }
      if (patch.author !== undefined)
        e.author = patch.author.trim().slice(0, 60);
      if (patch.description !== undefined)
        e.description = patch.description.trim().slice(0, 200);
      if (patch.admins !== undefined)
        e.admins = [...new Set(patch.admins.map((x) => String(x).trim()).filter(Boolean))].slice(0, 50);
      if (patch.enabled === false)
        e.status = "disabled";
      if (patch.enabled === true && e.status === "disabled")
        e.status = e.current ? "published" : "unpublished";
      if (patch.default === true)
        reg.default = id;
      if (patch.default === false && reg.default === id)
        reg.default = Object.keys(reg.systems).find((x) => x !== id && reg.systems[x].status !== "disabled") ?? null;
      if (e.status === "disabled" && reg.default === id)
        reg.default = Object.keys(reg.systems).find((x) => x !== id && reg.systems[x].status !== "disabled") ?? null;
      if (patch.enabled === true && e.status !== "disabled" && !reg.default)
        reg.default = id;
      e.updatedAt = now();
      writeJson(path10.join(this.root, "registry.json"), reg);
      return { ok: true, system: { id, ...e, default: reg.default === id } };
    });
  }
  async setCover(id, bytes, type) {
    this.need("admin");
    const ext = /png/.test(type) ? "png" : /jpe?g/.test(type) ? "jpg" : /webp/.test(type) ? "webp" : null;
    if (!ext)
      throw new DsError("SCHEMA_INVALID", "封面只支持 PNG、JPG、WebP");
    if (bytes.length > 2 * 1024 * 1024)
      throw new DsError("SCHEMA_INVALID", "封面不能超过 2 MB");
    const sig = ext === "png" ? bytes.subarray(0, 4).equals(Buffer.from([137, 80, 78, 71])) : ext === "jpg" ? bytes[0] === 255 && bytes[1] === 216 : bytes.subarray(8, 12).toString() === "WEBP";
    if (!sig)
      throw new DsError("SCHEMA_INVALID", "文件内容和图片格式不符");
    if (!this.registry().systems[id])
      throw new DsError("NOT_FOUND", `没有设计系统 ${id}`, 404);
    for (const x of ["png", "jpg", "webp"])
      rmSync4(path10.join(this.dir(id), `cover.${x}`), { force: true });
    writeAtomic(path10.join(this.dir(id), `cover.${ext}`), bytes);
    return this.withStore(() => {
      const reg = this.registry();
      reg.systems[id].cover = `cover.${ext}`;
      reg.systems[id].updatedAt = now();
      writeJson(path10.join(this.root, "registry.json"), reg);
      return { ok: true, cover: `cover.${ext}` };
    });
  }
  coverFile(id) {
    const c = this.registry().systems[id]?.cover;
    const p = c ? path10.join(this.dir(id), c) : "";
    if (!c || !existsSync7(p))
      throw new DsError("NOT_FOUND", "还没有封面", 404);
    return p;
  }
  imports(id) {
    const d = path10.join(this.dir(id), "imports");
    return existsSync7(d) ? readdirSync6(d).sort().map((x) => ({ importId: x, ...readJson2(path10.join(d, x, "result.json"), {}), manifest: readJson2(path10.join(d, x, "manifest.json"), {}) })) : [];
  }
}
function agentSelfCheck(releaseDir) {
  const agent = path10.join(releaseDir, "agent");
  const pages = [
    ...readdirSafe(path10.join(agent, "components")).map((d) => path10.join(agent, "components", d, "snippets.html")),
    ...readdirSafe(path10.join(agent, "patterns")).map((d) => path10.join(agent, "patterns", d, "template.html"))
  ].filter(existsSync7);
  if (!pages.length)
    return { ok: true, summary: "没有片段页", output: "" };
  const runner = spawnSync2("node", ["--version"]).status === 0 ? "node" : process.execPath;
  const r = spawnSync2(runner, [path10.join(agent, "scripts/check.mjs"), ...pages], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const failed = (r.stdout.match(/错误 [1-9]\d* 个/g) ?? []).length;
  return { ok: r.status === 0, summary: `${pages.length} 页，${failed} 页有错误`, output: r.status === 0 ? "" : r.stdout.slice(0, 4000) };
}
var now = () => new Date().toISOString(), ridNum = (r) => Number(r.slice(1)), SEMVER2, cmpVer = (a, b) => {
  const x = SEMVER2.exec(a).slice(1).map(Number), y = SEMVER2.exec(b).slice(1).map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}, entryHash = (content) => createHash2("sha256").update(JSON.stringify(content, (_key, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value) ?? "undefined").digest("hex"), readdirSafe = (d) => existsSync7(d) ? readdirSync6(d).filter((x) => statSync4(path10.join(d, x)).isDirectory()).sort() : [];
var init_store = __esm(() => {
  init_renderCheck();
  init_combos();
  init_io();
  init_validate();
  init_build();
  init_aliases();
  init_write();
  init_fsx();
  init_transaction();
  init_package();
  SEMVER2 = /^(\d+)\.(\d+)\.(\d+)$/;
});

// src/store/permissions.ts
import { existsSync as existsSync8, readFileSync as readFileSync9 } from "node:fs";
import path12 from "node:path";
function canManage(storeRoot, systemId) {
  const f = permissionsFile(storeRoot);
  if (!existsSync8(f))
    return true;
  let p;
  try {
    p = JSON.parse(readFileSync9(f, "utf8"));
  } catch {
    return false;
  }
  if (p.currentUserIsAdmin === false)
    return false;
  if (p.superAdmin !== false || !p.currentUser)
    return true;
  if (!systemId)
    return false;
  try {
    const reg = JSON.parse(readFileSync9(path12.join(storeRoot, "registry.json"), "utf8"));
    const admins = reg.systems?.[systemId]?.admins ?? [];
    return admins.includes(p.currentUser);
  } catch {
    return false;
  }
}
var permissionsFile = (storeRoot) => path12.join(storeRoot, "..", "ds-kit", "permissions.json");
var init_permissions = () => {};

// src/migrate/unify.ts
function parseHtml(html) {
  const root = { tag: "#root", attrs: [], self: false, children: [] };
  const stack = [root];
  const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<`]+)))?/g;
  for (const m of html.matchAll(/<!--([\s\S]*?)-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"'=<`]+))?)*)\s*(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      top.children.push({ comment: m[1] });
      continue;
    }
    if (m[6] !== undefined) {
      top.children.push({ text: decode(m[6]) });
      continue;
    }
    const tag = m[3].toLowerCase();
    if (m[2]) {
      const i = stack.map((e) => e.tag).lastIndexOf(tag);
      if (i > 0)
        stack.length = i;
      continue;
    }
    const el = { tag, attrs: [...m[4].matchAll(ATTR)].map((a) => {
      const v = a[2] ?? a[3] ?? a[4];
      return [a[1], v === undefined ? null : decode(v)];
    }), self: !!m[5], children: [] };
    top.children.push(el);
    if (!el.self && !VOID.has(tag))
      stack.push(el);
  }
  return root.children;
}
function canonical(nodes) {
  const out = [];
  let text = "";
  const flush = () => {
    if (text)
      out.push(`T:${text}`);
    text = "";
  };
  for (const n of nodes) {
    if (isText(n)) {
      text += n.text;
      continue;
    }
    flush();
    if (!isEl(n)) {
      out.push(`C:${n.comment}`);
      continue;
    }
    const attrs = n.attrs.map(([k, v]) => [k, k === "class" && v !== null ? v.split(/\s+/).filter(Boolean).join(" ") : v]).filter(([k, v]) => !((k === "class" || k === "style") && (v === "" || v === null))).map(([k, v]) => v === null || v === "" && k !== "class" && k !== "style" && k !== "value" ? k : `${k}=${JSON.stringify(v)}`).sort();
    out.push(`<${n.tag} ${attrs.join(" ")}>${canonical(n.children)}</${n.tag}>`);
  }
  flush();
  return out.join("");
}
function align(skel, list) {
  const score = (a, b) => {
    if (isText(a) && isText(b))
      return 2;
    if (isEl(a) && isEl(b) && a.tag === b.tag)
      return firstClass(a) === firstClass(b) ? 3 : 1;
    if (!isEl(a) && !isText(a) && !isEl(b) && !isText(b))
      return a.comment === b.comment ? 2 : 0;
    return 0;
  };
  const n = skel.length, m = list.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i2 = n - 1;i2 >= 0; i2--)
    for (let j2 = m - 1;j2 >= 0; j2--) {
      const s = score(skel[i2].proto, list[j2]);
      dp[i2][j2] = Math.max(dp[i2 + 1][j2], dp[i2][j2 + 1], s ? dp[i2 + 1][j2 + 1] + s : 0);
    }
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m) {
      const s = score(skel[i].proto, list[j]);
      if (s && dp[i][j] === dp[i + 1][j + 1] + s) {
        out.push([i++, j++]);
        continue;
      }
    }
    if (i < n && (j >= m || dp[i][j] === dp[i + 1][j]))
      out.push([i++, -1]);
    else
      out.push([-1, j++]);
  }
  return out;
}
function mergeLists(lists, values, names, ctx) {
  let skel = [];
  lists.forEach((list, ci) => {
    if (!list)
      return;
    const next = [];
    for (const [a, b] of align(skel, list)) {
      if (a >= 0 && b >= 0) {
        skel[a].members.set(ci, list[b]);
        next.push(skel[a]);
      } else if (a >= 0)
        next.push(skel[a]);
      else
        next.push({ proto: list[b], members: new Map([[ci, list[b]]]) });
    }
    skel = next;
  });
  const name = (base) => {
    let n = base, i = 2;
    while (names.has(n))
      n = `${base}${i++}`;
    names.add(n);
    return n;
  };
  const present = lists.map((l) => !!l);
  const set = (k, f) => present.forEach((p, ci) => {
    if (p)
      (values[ci] ??= {})[k] = f(ci);
  });
  let tpl = "";
  for (const it of skel) {
    const all = present.every((p, ci) => !p || it.members.has(ci));
    if (isText(it.proto)) {
      const vs = present.map((p, ci) => p ? it.members.get(ci)?.text ?? "" : undefined);
      const defined = vs.filter((v) => v !== undefined);
      if (all && defined.every((v) => v === defined[0])) {
        tpl += escapeHtml(defined[0]);
        continue;
      }
      const k2 = name(`${ctx}Text`);
      set(k2, (ci) => vs[ci]);
      tpl += `{{${k2}}}`;
      continue;
    }
    if (!isEl(it.proto)) {
      const body3 = `<!--${it.proto.comment}-->`;
      if (all) {
        tpl += body3;
        continue;
      }
      const k2 = name(`show${cap(ctx)}Note`);
      set(k2, (ci) => it.members.has(ci));
      tpl += `{{#${k2}}}${body3}{{/${k2}}}`;
      continue;
    }
    const els = new Map([...it.members].map(([ci, n]) => [ci, n]));
    const base = camel(firstClass(it.proto) ?? it.proto.tag) || it.proto.tag;
    let open = `<${it.proto.tag}`;
    const attrNames = [...new Set([...els.values()].flatMap((e) => e.attrs.map((a) => a[0])))];
    for (const an of attrNames) {
      const vals = [...els].map(([ci, e]) => [ci, e.attrs.find((a) => a[0] === an)]);
      const has = vals.every(([, a]) => a);
      const strs = vals.map(([, a]) => a ? a[1] : undefined);
      if (has && strs.every((v) => v === strs[0])) {
        open += strs[0] === null ? ` ${an}` : ` ${an}="${escapeHtml(strs[0])}"`;
        continue;
      }
      if (an === "class") {
        const lists2 = vals.map(([ci, a]) => [ci, (a?.[1] ?? "").split(/\s+/).filter(Boolean)]);
        const first = lists2[0][1];
        let n = 0;
        while (n < first.length && lists2.every(([, l]) => l[n] === first[n]))
          n++;
        const common = first.slice(0, n);
        const k3 = name(`${base}Class`);
        const byCi2 = new Map(lists2.map(([ci, l]) => [ci, l.slice(common.length).join(" ")]));
        set(k3, (ci) => byCi2.get(ci));
        open += ` class="${[...common, `{{${k3}}}`].join(" ")}"`;
        continue;
      }
      if (an !== "value" && strs.every((v) => v === null || v === undefined || v === "")) {
        const k3 = name(`${base}${cap(camel(an))}`);
        const byCi2 = new Map(vals.map(([ci, a]) => [ci, !!a]));
        set(k3, (ci) => byCi2.get(ci) ?? false);
        open += `{{#${k3}}} ${an}{{/${k3}}}`;
        continue;
      }
      const k2 = name(`${base}${cap(camel(an))}`);
      const byCi = new Map(vals.map(([ci, a]) => [ci, a?.[1] ?? ""]));
      set(k2, (ci) => byCi.get(ci) ?? "");
      if (has) {
        open += ` ${an}="{{${k2}}}"`;
        continue;
      }
      const on = name(`has${cap(k2)}`);
      const present2 = new Map(vals.map(([ci, a]) => [ci, !!a]));
      set(on, (ci) => present2.get(ci) ?? false);
      open += `{{#${on}}} ${an}="{{${k2}}}"{{/${on}}}`;
    }
    const self = it.proto.self;
    const inner = self || VOID.has(it.proto.tag) ? "" : mergeLists(lists.map((_l, ci) => els.get(ci)?.children), values, names, base);
    const body2 = self ? `${open}/>` : VOID.has(it.proto.tag) ? `${open}>` : `${open}>${inner}</${it.proto.tag}>`;
    if (all) {
      tpl += body2;
      continue;
    }
    const k = name(`show${cap(base)}`);
    set(k, (ci) => it.members.has(ci));
    tpl += `{{#${k}}}${body2}{{/${k}}}`;
  }
  return tpl;
}
function factor(rows, axes) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.v)))].sort();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const data = {};
  const axisData = Object.fromEntries(axes.map((a) => [a, {}]));
  const overrides = new Map;
  for (const k of keys) {
    const defined = rows.filter((r) => r.v[k] !== undefined);
    if (defined.every((r) => same(r.v[k], defined[0].v[k]))) {
      data[k] = defined[0].v[k];
      continue;
    }
    let best;
    for (const a of axes) {
      const map = new Map;
      for (const val of new Set(defined.map((r) => r.when[a]))) {
        const counts = new Map;
        for (const r of defined.filter((r2) => r2.when[a] === val))
          counts.set(JSON.stringify(r.v[k]), (counts.get(JSON.stringify(r.v[k])) ?? 0) + 1);
        map.set(val, JSON.parse([...counts].sort((x, y) => y[1] - x[1])[0][0]));
      }
      const hits = defined.filter((r) => same(map.get(r.when[a]), r.v[k])).length;
      if (!best || hits > best.hits)
        best = { axis: a, map, hits };
    }
    for (const [val, x] of best.map)
      (axisData[best.axis][val] ??= {})[k] = x;
    for (const r of defined)
      if (!same(best.map.get(r.when[best.axis]), r.v[k])) {
        const key = JSON.stringify(r.when);
        const o = overrides.get(key) ?? { when: r.when, data: {} };
        o.data[k] = r.v[k];
        overrides.set(key, o);
      }
  }
  return { data, axisData, overrides: [...overrides.values()] };
}
function inferTemplate(trees, name) {
  const values = trees.map(() => ({}));
  const template = mergeLists(trees, values, new Set(["slot"]), camel(name));
  return { template, values: values.map((v) => v ?? {}) };
}
function serializeHtml(nodes) {
  return nodes.map((n) => {
    if (isText(n))
      return escapeHtml(n.text);
    if (!isEl(n))
      return `<!--${n.comment}-->`;
    const attrs = n.attrs.map(([k, v]) => v === null ? ` ${k}` : ` ${k}="${escapeHtml(v)}"`).join("");
    if (n.self)
      return `<${n.tag}${attrs}/>`;
    if (VOID.has(n.tag))
      return `<${n.tag}${attrs}>`;
    return `<${n.tag}${attrs}>${serializeHtml(n.children)}</${n.tag}>`;
  }).join("");
}
var isEl = (n) => ("tag" in n), isText = (n) => ("text" in n), VOID, decode = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"), firstClass = (el) => (el.attrs.find((a) => a[0] === "class")?.[1] ?? "").split(/\s+/).filter(Boolean)[0], camel = (s) => s.replace(/[^A-Za-z0-9]+(.)?/g, (_m, c) => c ? c.toUpperCase() : "").replace(/^[A-Z]/, (c) => c.toLowerCase()), cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
var init_unify = __esm(() => {
  init_tpl();
  init_combos();
  VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
});

// src/mcp/server.ts
var exports_server = {};
__export(exports_server, {
  serveMcp: () => serveMcp,
  createTools: () => createTools,
  adminRemote: () => adminRemote
});
import { spawnSync as spawnSync4 } from "node:child_process";
import { copyFileSync as copyFileSync2, existsSync as existsSync13, mkdirSync as mkdirSync8, readFileSync as readFileSync14, readdirSync as readdirSync11 } from "node:fs";
import path17 from "node:path";
import { createInterface } from "node:readline";
async function remoteCall(method, p, body2) {
  const base = process.env.DS_DSM_URL, token = process.env.DS_DSM_TOKEN;
  if (!base || !token)
    throw new DsError("UNAVAILABLE", "管理工具需要 Octo 桌面端转发到设计系统后台；请重启 Octo 后再试");
  const res = await fetch(`${base}${p}`, { method, headers: { "content-type": "application/json", "x-dsm-token": token }, body: body2 === undefined ? undefined : JSON.stringify(body2) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const first = data.errors?.[0];
    const code = res.status === 403 ? "FORBIDDEN" : res.status === 401 ? "UNAUTHORIZED" : first?.code ?? "REMOTE";
    throw new DsError(code, first?.message ?? data.error ?? `后台返回 ${res.status}`, res.status);
  }
  return data;
}
function createTools(storeRoot, opts = {}) {
  const store = new Store(storeRoot, "octo", opts.by ?? "agent");
  const read = (p) => readFileSync14(p, "utf8");
  const sys = (a) => {
    if (adminRemote() && typeof a.system === "string" && /^[a-z][a-z0-9-]*$/.test(a.system))
      return a.system;
    const reg = store.registry();
    const id = a.system || reg.default || Object.keys(reg.systems)[0];
    if (!id || !reg.systems[id])
      throw new DsError("NOT_FOUND", `没有设计系统 ${a.system ?? ""}；可用：${Object.keys(reg.systems).join("、") || "无"}`);
    if (reg.systems[id].status === "disabled")
      throw new DsError("DISABLED", `设计系统 ${id} 已停用`);
    return id;
  };
  const current = (id) => {
    const rid = store.pointer(id)?.current;
    if (!rid)
      throw new DsError("NOT_PUBLISHED", `设计系统 ${id} 还没有发布`);
    const root = path17.join(storeRoot, id, "releases", rid);
    return { rid, version: store.release(id, rid).version, agent: path17.join(root, "agent"), site: path17.join(root, "site") };
  };
  const json2 = (p) => JSON.parse(read(p));
  const components = (id) => {
    const r = current(id);
    const ix = json2(path17.join(r.site, "components/index.json"));
    return ix.items.flatMap((p) => {
      const spec = json2(path17.join(r.site, "components", p));
      if (spec.status === "deprecated")
        return [];
      const matrix = json2(path17.join(r.site, "components", p.replace(/spec\.json$/, "preview.json")));
      return [{ id: spec.id, name: spec.title, enName: spec.name, category: spec.group, summary: spec.summary, pixso: !!spec.pixso, combos: Object.keys(matrix.combos) }];
    });
  };
  const find = (id, key) => {
    const c = components(id).find((x) => x.id === key || x.enName.toLowerCase() === key.toLowerCase());
    if (!c)
      throw new DsError("NOT_FOUND", `没有组件 ${key}；先用 ds_list_components 查看`);
    return c;
  };
  const tools = [
    {
      name: "ds_list_systems",
      description: "列出可用的设计系统：id、名称、当前版本。",
      inputSchema: { type: "object", properties: {} },
      run: () => {
        const reg = store.registry();
        return Object.entries(reg.systems).filter(([, e]) => e.status !== "disabled").map(([id, e]) => {
          const rid = store.pointer(id)?.current;
          return `${id}　${e.name}　${rid ? `V${store.release(id, rid).version}` : "未发布"}${reg.default === id ? "　（默认）" : ""}`;
        }).join(`
`) || "没有可用的设计系统";
      }
    },
    {
      name: "ds_get_guide",
      description: "设计手册（风格、颜色角色、字号层级、布局、内容状态、Do/Don't），Token 已替换为当前值。生成或修改界面前先读。section 填章节标题里的词，只返回那一节。",
      inputSchema: { type: "object", properties: { ...SYSTEM, section: S("章节标题关键词，如「颜色」「布局」；不填返回全文") } },
      run: (a) => {
        const r = current(sys(a));
        const md = read(path17.join(r.agent, "README.md"));
        if (!a.section)
          return `（V${r.version}）
${md}`;
        const parts = md.split(/^(?=## )/m).filter((p) => p.startsWith("## ") && p.split(`
`)[0].includes(String(a.section)));
        return parts.length ? parts.join(`
`) : `手册里没有标题含「${a.section}」的章节。章节：${md.match(/^## .+$/gm)?.map((h) => h.slice(3)).join("、")}`;
      }
    },
    {
      name: "ds_search_tokens",
      description: "按名称、用途或值搜索 Token，返回名称、当前值、引用和用途。写样式时用 var(--名称)。",
      inputSchema: { type: "object", properties: { ...SYSTEM, query: S("关键词，如「主色」「斑马纹」「32px」「brand」"), category: S("可选：color / typography / spacing / radius / shadow / other") }, required: ["query"] },
      run: (a) => {
        const r = current(sys(a));
        const view = json2(path17.join(r.site, "token.json"));
        const q = String(a.query).toLowerCase();
        const rows = [];
        for (const [cat, sec] of Object.entries(view)) {
          if (!sec || typeof sec !== "object" || !Array.isArray(sec.groups) || a.category && a.category !== cat)
            continue;
          for (const g of sec.groups)
            for (const t of g.tokens) {
              const value = t.value ?? (t.fontSize ? `${t.fontSize} / ${t.lineHeight}` : "");
              const hay = `${t.name} ${value} ${t.desc ?? ""} ${g.label}`.toLowerCase();
              if (hay.includes(q))
                rows.push(`${t.name} = ${value}${t.ref ? `（引用 ${t.ref}）` : ""}${t.desc ? `　${t.desc}` : ""}　[${g.label}]`);
            }
        }
        return rows.length ? `${rows.slice(0, 40).join(`
`)}${rows.length > 40 ? `
…共 ${rows.length} 个，换更具体的关键词` : ""}` : `没有匹配「${a.query}」的 Token`;
      }
    },
    {
      name: "ds_list_components",
      description: "组件目录：id、名称、用途、组合数、是否关联 Pixso。先在这里挑组件，再用 ds_get_component 取片段。",
      inputSchema: { type: "object", properties: { ...SYSTEM, category: S("可选：分类名，如「通用类」") } },
      run: (a) => {
        const list = components(sys(a)).filter((c) => !a.category || c.category === a.category);
        return list.map((c) => `${c.id}　${c.name} ${c.enName}　[${c.category}]　${c.combos.length} 个组合${c.pixso ? "　已关联 Pixso" : ""}
　${c.summary}`).join(`
`);
      }
    },
    {
      name: "ds_get_component",
      description: "组件用法、属性表和代码片段（带关联属性，直接复制使用）。combo 填组合键（如 variant=primary&state=default）取指定组合；不填返回默认组合和常用变体。",
      inputSchema: { type: "object", properties: { ...SYSTEM, id: S("组件 id 或英文名，如 button / Button"), combo: S("可选：组合键") }, required: ["id"] },
      run: (a) => {
        const id = sys(a);
        const c = find(id, String(a.id));
        const r = current(id);
        if (!a.combo)
          return `${read(path17.join(r.agent, "components", c.enName, "README.md"))}

可用组合：${c.combos.join("、")}`;
        const html = read(path17.join(r.agent, "components", c.enName, "snippets.html"));
        const key = String(a.combo).replace(/&/g, "&amp;");
        const m = new RegExp(`data-combo="${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">[\\s\\S]*?<!-- 片段开始 -->\\n([\\s\\S]*?)\\n<!-- 片段结束 -->`).exec(html);
        if (!m)
          return `没有组合 ${a.combo}。可用组合：${c.combos.join("、")}`;
        return `${c.name} ${c.enName} · ${a.combo}

${m[1]}`;
      }
    },
    {
      name: "ds_list_patterns",
      description: "页面骨架目录（列表页、表单页等）：适用场景和 id。",
      inputSchema: { type: "object", properties: { ...SYSTEM } },
      run: (a) => {
        const r = current(sys(a));
        const p = path17.join(r.agent, "patterns/index.md");
        return existsSync13(p) ? read(p) : "本设计系统没有页面骨架";
      }
    },
    {
      name: "ds_get_pattern",
      description: "页面骨架的说明和整页 HTML（内容区有开始 / 结束注释，只改中间部分）。",
      inputSchema: { type: "object", properties: { ...SYSTEM, id: S("骨架 id，如 list-page") }, required: ["id"] },
      run: (a) => {
        const r = current(sys(a));
        const dir = path17.join(r.agent, "patterns", String(a.id));
        if (!existsSync13(dir))
          throw new DsError("NOT_FOUND", `没有骨架 ${a.id}；先用 ds_list_patterns 查看`);
        return `${read(path17.join(dir, "README.md"))}

---- template.html ----
${read(path17.join(dir, "template.html"))}`;
      }
    },
    {
      name: "ds_install_assets",
      description: "把当前版本的 tokens.css 和组件样式复制到产物目录下的 <id>-assets/（版本相同时跳过）。返回页面 <head> 里要写的两行。",
      inputSchema: { type: "object", properties: { ...SYSTEM, dir: S("产物目录的绝对路径") }, required: ["dir"] },
      run: (a) => {
        const id = sys(a);
        const r = current(id);
        const cssFile = readdirCss(path17.join(r.agent, "components"));
        const out = path17.join(String(a.dir), `${id}-assets`);
        mkdirSync8(out, { recursive: true });
        const first = (p) => existsSync13(p) ? read(p).split(`
`)[0] : "";
        const fresh = first(path17.join(out, "tokens.css")) === first(path17.join(r.agent, "tokens/tokens.css"));
        if (!fresh) {
          copyFileSync2(path17.join(r.agent, "tokens/tokens.css"), path17.join(out, "tokens.css"));
          copyFileSync2(path17.join(r.agent, "components", cssFile), path17.join(out, cssFile));
        }
        return `${fresh ? "样式已是" : "已复制"} V${r.version} 到 ${out}
<link rel="stylesheet" href="${id}-assets/tokens.css">
<link rel="stylesheet" href="${id}-assets/${cssFile}">`;
      }
    },
    {
      name: "ds_check_page",
      description: "自检页面：写死颜色、不存在的 Token 或类名、丢失的 Pixso 关联属性。返回错误和提醒，按报告修到 0 个错误。",
      inputSchema: { type: "object", properties: { ...SYSTEM, path: S("页面 html 的绝对路径") }, required: ["path"] },
      run: (a) => {
        const r = current(sys(a));
        const runner = spawnSync4("node", ["--version"]).status === 0 ? "node" : process.execPath;
        const res = spawnSync4(runner, [path17.join(r.agent, "scripts/check.mjs"), String(a.path)], { encoding: "utf8" });
        return (res.stdout || res.stderr).trim();
      }
    },
    {
      name: "ds_get_source",
      admin: true,
      description: "取草稿里的定义（JSON 或 Markdown）和草稿修订号。kind：token（key 为 Token 名）/ component / pattern / guide（key 为 id）。修改前先读。",
      inputSchema: { type: "object", properties: { ...SYSTEM, kind: { type: "string", enum: ["token", "component", "pattern", "guide"] }, key: S("Token 名或 id") }, required: ["kind", "key"] },
      run: async (a) => {
        const id = sys(a);
        if (adminRemote()) {
          const q = new URLSearchParams({ kind: String(a.kind), key: String(a.key) });
          const r = await remoteCall("GET", `${adminPath(id, "source")}?${q}`);
          return typeof r.content === "string" ? `修订号 ${r.revision}

${r.content}` : JSON.stringify(r, null, 2);
        }
        if (a.kind === "token") {
          const t = store.getSource(id, "tokens");
          const tok = t.content.tokens[String(a.key)];
          if (!tok)
            throw new DsError("NOT_FOUND", `草稿里没有 Token ${a.key}`);
          return JSON.stringify({ revision: t.revision, token: a.key, content: tok }, null, 2);
        }
        const s = store.getSource(id, a.kind, String(a.key));
        return typeof s.content === "string" ? `修订号 ${s.revision}

${s.content}` : JSON.stringify({ revision: s.revision, file: s.file, content: s.content }, null, 2);
      }
    },
    {
      name: "ds_validate",
      admin: true,
      description: "只校验一个候选定义（不写入）：数据格式、引用、组件范式、模板渲染。返回错误和提醒。",
      inputSchema: { type: "object", properties: { ...SYSTEM, kind: { type: "string", enum: ["token", "component", "pattern", "guide"] }, key: S("Token 名或 id"), content: { description: CONTENT_DOC } }, required: ["kind", "key", "content"] },
      run: async (a) => {
        const id = sys(a);
        const content = contentArg(a);
        if (adminRemote())
          return report(await remoteCall("POST", adminPath(id, "validate"), { kind: a.kind, key: String(a.key), content }));
        const c = a.kind === "token" ? tokenCandidate(store, id, String(a.key), content) : { kind: a.kind, key: String(a.key), content };
        return report(store.validate(id, c));
      }
    },
    {
      name: "ds_propose",
      admin: true,
      description: "提交修改：先校验，通过后放进「待确认」，管理员在设计系统页接受后才写入草稿。不通过返回错误码和原因。summary 用一句话说明改了什么。",
      inputSchema: { type: "object", properties: { ...SYSTEM, kind: { type: "string", enum: ["token", "component", "pattern", "guide"] }, key: S("Token 名或 id"), content: { description: `${CONTENT_DOC}；token 填 null 表示删除` }, summary: S("一句话说明") }, required: ["kind", "key", "content", "summary"] },
      run: async (a) => {
        const input = { kind: a.kind, key: String(a.key), content: contentArg(a), summary: String(a.summary) };
        const r = adminRemote() ? await remoteCall("POST", adminPath(sys(a), "propose"), input) : await store.propose(sys(a), input);
        return r.queued ? `已提交，等待管理员在设计系统页确认（编号 ${r.pendingId}）。${r.warnings.length ? `
提醒：
${r.warnings.map((w) => `- ${w.code} ${w.message}`).join(`
`)}` : ""}` : `没有提交，校验不通过：
${report(r)}`;
      }
    },
    {
      name: "ds_link_pixso",
      admin: true,
      description: "把组件关联到 Pixso 设计组件：读取链接指向的 Pixso 组件（用 Octo 已有的 Pixso 授权），生成组件的 design.pixso，并按 ds_propose 提交到「待确认」。url 是 Pixso 里该组件（或组件集）的链接，要带 item-id。",
      inputSchema: { type: "object", properties: { ...SYSTEM, id: S("组件 id"), url: S("Pixso 组件链接，如 https://pixso.cn/app/design/<文件>?item-id=2:820") }, required: ["id", "url"] },
      run: async (a) => {
        const id = sys(a);
        const base = process.env.DS_DSM_URL, token = process.env.DS_DSM_TOKEN;
        if (!base || !token)
          throw new DsError("UNAVAILABLE", "读取 Pixso 需要 Octo 桌面端；请让管理员在设计系统页的「编辑」里关联");
        const res = await fetch(`${base}/api/pixso/resolve`, { method: "POST", headers: { "content-type": "application/json", "x-dsm-token": token }, body: JSON.stringify({ url: a.url }) });
        const body2 = await res.json().catch(() => ({}));
        if (!res.ok || !body2.mapping)
          throw new DsError("PIXSO", `读取 Pixso 组件失败：${body2.error ?? res.status}（未连接 Pixso 时请管理员先在设计系统页连接）`);
        const comp = adminRemote() ? (await remoteCall("GET", `${adminPath(id, "source")}?${new URLSearchParams({ kind: "component", key: String(a.id) })}`)).content : store.getSource(id, "component", String(a.id)).content;
        const keep = comp.design?.pixso?.identityClass;
        const next = { ...comp, design: { ...comp.design ?? {}, pixso: { ...body2.mapping, ...keep ? { identityClass: keep } : {}, linkedAt: new Date().toISOString() } } };
        const linkInput = { kind: "component", key: String(a.id), content: next, summary: `关联 Pixso：${comp.name} → ${body2.mapping.designName ?? body2.mapping.nodeId}` };
        const r = adminRemote() ? await remoteCall("POST", adminPath(id, "propose"), linkInput) : await store.propose(id, linkInput);
        return r.queued ? `已读取 Pixso 组件「${body2.mapping.designName}」（${body2.mapping.variantCount ?? "?"} 个变体），关联已提交，等待管理员确认（编号 ${r.pendingId}）` : `没有提交：
${report(r)}`;
      }
    }
  ];
  return tools;
}
function readdirCss(dir) {
  const f = readdirSync11(dir).find((x) => x.endsWith(".css"));
  if (!f)
    throw new DsError("NOT_FOUND", "Agent 包里没有组件样式");
  return f;
}
function contentArg(a) {
  const v = a.content;
  if (a.kind === "guide" || typeof v !== "string")
    return v;
  const t = v.trim();
  if (t === "null")
    return null;
  if (!/^[[{]/.test(t))
    return v;
  try {
    return JSON.parse(t);
  } catch {
    throw new DsError("SCHEMA_INVALID", "content 应是 JSON 对象；收到的字符串不是有效 JSON");
  }
}
function tokenCandidate(store, id, key, content) {
  const t = structuredClone(store.getSource(id, "tokens").content);
  if (content === null)
    delete t.tokens[key];
  else
    t.tokens[key] = content;
  return { kind: "tokens", content: t };
}
function report(r) {
  if (r.ok && !r.warnings.length)
    return "通过：0 个错误，0 个提醒";
  return [`${r.ok ? "通过" : "不通过"}：${r.errors.length} 个错误，${r.warnings.length} 个提醒`, ...r.errors.map((e) => `✗ ${e.code} ${e.file}${e.path ? ` ${e.path}` : ""}：${e.message}`), ...r.warnings.map((w) => `! ${w.code}：${w.message}`)].join(`
`);
}
function serveMcp(storeRoot, opts = {}) {
  const tools = createTools(storeRoot, opts).filter((t) => opts.tools === "admin" || !t.admin);
  const out = (msg) => process.stdout.write(JSON.stringify(msg) + `
`);
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    if (!line.trim())
      return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return out({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    const reply = (result) => msg.id !== undefined && out({ jsonrpc: "2.0", id: msg.id, result });
    switch (msg.method) {
      case "initialize":
        return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "octo-design-system", version: KIT_VERSION } });
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const t = tools.find((x) => x.name === msg.params?.name);
        if (!t)
          return reply({ isError: true, content: [{ type: "text", text: `没有工具 ${msg.params?.name}` }] });
        const target = msg.params?.arguments?.system;
        if (t.admin && !adminRemote() && !canManage(storeRoot, typeof target === "string" && target ? target : readDefault(storeRoot)))
          return reply({ isError: true, content: [{ type: "text", text: "FORBIDDEN：只有设计系统管理员能使用管理工具。请告诉用户需要管理员来做这件事。" }] });
        try {
          return reply({ content: [{ type: "text", text: await t.run(msg.params?.arguments ?? {}) }] });
        } catch (e) {
          return reply({ isError: true, content: [{ type: "text", text: e instanceof DsError ? `${e.code}：${e.message}` : String(e.message ?? e) }] });
        }
      }
      default:
        if (msg.id !== undefined && !String(msg.method).startsWith("notifications/"))
          out({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } });
    }
  });
  return new Promise((resolve2) => rl.on("close", () => resolve2()));
}
var S = (description) => ({ type: "string", description }), SYSTEM, adminRemote = () => process.env.DS_ADMIN_REMOTE === "1", adminPath = (id, op) => `/api/ws/${encodeURIComponent(id)}/admin/${op}`, CONTENT_DOC = "完整的新定义。token / component / pattern 传 JSON 对象（Token 对象、component.json、pattern.json 的内容），guide 传 Markdown 文本", readDefault = (storeRoot) => {
  try {
    return JSON.parse(readFileSync14(path17.join(storeRoot, "registry.json"), "utf8")).default ?? undefined;
  } catch {
    return;
  }
};
var init_server = __esm(() => {
  init_store();
  init_fsx();
  init_permissions();
  SYSTEM = { system: S("设计系统 id（如 gts）；不填用默认设计系统") };
});

// src/migrate/unify.ts
var exports_unify = {};
__export(exports_unify, {
  unifyComponent: () => unifyComponent,
  shapeCount: () => shapeCount,
  serializeHtml: () => serializeHtml2,
  parseHtml: () => parseHtml2,
  isEl: () => isEl2,
  inferTemplate: () => inferTemplate2,
  factor: () => factor2,
  canonical: () => canonical2
});
function parseHtml2(html) {
  const root = { tag: "#root", attrs: [], self: false, children: [] };
  const stack = [root];
  const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<`]+)))?/g;
  for (const m of html.matchAll(/<!--([\s\S]*?)-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"'=<`]+))?)*)\s*(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) {
      top.children.push({ comment: m[1] });
      continue;
    }
    if (m[6] !== undefined) {
      top.children.push({ text: decode2(m[6]) });
      continue;
    }
    const tag = m[3].toLowerCase();
    if (m[2]) {
      const i = stack.map((e) => e.tag).lastIndexOf(tag);
      if (i > 0)
        stack.length = i;
      continue;
    }
    const el = { tag, attrs: [...m[4].matchAll(ATTR)].map((a) => {
      const v = a[2] ?? a[3] ?? a[4];
      return [a[1], v === undefined ? null : decode2(v)];
    }), self: !!m[5], children: [] };
    top.children.push(el);
    if (!el.self && !VOID2.has(tag))
      stack.push(el);
  }
  return root.children;
}
function canonical2(nodes) {
  const out = [];
  let text2 = "";
  const flush = () => {
    if (text2)
      out.push(`T:${text2}`);
    text2 = "";
  };
  for (const n of nodes) {
    if (isText2(n)) {
      text2 += n.text;
      continue;
    }
    flush();
    if (!isEl2(n)) {
      out.push(`C:${n.comment}`);
      continue;
    }
    const attrs = n.attrs.map(([k, v]) => [k, k === "class" && v !== null ? v.split(/\s+/).filter(Boolean).join(" ") : v]).filter(([k, v]) => !((k === "class" || k === "style") && (v === "" || v === null))).map(([k, v]) => v === null || v === "" && k !== "class" && k !== "style" && k !== "value" ? k : `${k}=${JSON.stringify(v)}`).sort();
    out.push(`<${n.tag} ${attrs.join(" ")}>${canonical2(n.children)}</${n.tag}>`);
  }
  flush();
  return out.join("");
}
function align2(skel, list) {
  const score = (a, b) => {
    if (isText2(a) && isText2(b))
      return 2;
    if (isEl2(a) && isEl2(b) && a.tag === b.tag)
      return firstClass2(a) === firstClass2(b) ? 3 : 1;
    if (!isEl2(a) && !isText2(a) && !isEl2(b) && !isText2(b))
      return a.comment === b.comment ? 2 : 0;
    return 0;
  };
  const n = skel.length, m = list.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i2 = n - 1;i2 >= 0; i2--)
    for (let j2 = m - 1;j2 >= 0; j2--) {
      const s = score(skel[i2].proto, list[j2]);
      dp[i2][j2] = Math.max(dp[i2 + 1][j2], dp[i2][j2 + 1], s ? dp[i2 + 1][j2 + 1] + s : 0);
    }
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m) {
      const s = score(skel[i].proto, list[j]);
      if (s && dp[i][j] === dp[i + 1][j + 1] + s) {
        out.push([i++, j++]);
        continue;
      }
    }
    if (i < n && (j >= m || dp[i][j] === dp[i + 1][j]))
      out.push([i++, -1]);
    else
      out.push([-1, j++]);
  }
  return out;
}
function mergeLists2(lists, values, names, ctx) {
  let skel = [];
  lists.forEach((list, ci) => {
    if (!list)
      return;
    const next = [];
    for (const [a, b] of align2(skel, list)) {
      if (a >= 0 && b >= 0) {
        skel[a].members.set(ci, list[b]);
        next.push(skel[a]);
      } else if (a >= 0)
        next.push(skel[a]);
      else
        next.push({ proto: list[b], members: new Map([[ci, list[b]]]) });
    }
    skel = next;
  });
  const name = (base) => {
    let n = base, i = 2;
    while (names.has(n))
      n = `${base}${i++}`;
    names.add(n);
    return n;
  };
  const present = lists.map((l) => !!l);
  const set = (k, f) => present.forEach((p, ci) => {
    if (p)
      (values[ci] ??= {})[k] = f(ci);
  });
  let tpl = "";
  for (const it of skel) {
    const all = present.every((p, ci) => !p || it.members.has(ci));
    if (isText2(it.proto)) {
      const vs = present.map((p, ci) => p ? it.members.get(ci)?.text ?? "" : undefined);
      const defined = vs.filter((v) => v !== undefined);
      if (all && defined.every((v) => v === defined[0])) {
        tpl += escapeHtml(defined[0]);
        continue;
      }
      const k2 = name(`${ctx}Text`);
      set(k2, (ci) => vs[ci]);
      tpl += `{{${k2}}}`;
      continue;
    }
    if (!isEl2(it.proto)) {
      const body3 = `<!--${it.proto.comment}-->`;
      if (all) {
        tpl += body3;
        continue;
      }
      const k2 = name(`show${cap2(ctx)}Note`);
      set(k2, (ci) => it.members.has(ci));
      tpl += `{{#${k2}}}${body3}{{/${k2}}}`;
      continue;
    }
    const els = new Map([...it.members].map(([ci, n]) => [ci, n]));
    const base = camel2(firstClass2(it.proto) ?? it.proto.tag) || it.proto.tag;
    let open = `<${it.proto.tag}`;
    const attrNames = [...new Set([...els.values()].flatMap((e) => e.attrs.map((a) => a[0])))];
    for (const an of attrNames) {
      const vals = [...els].map(([ci, e]) => [ci, e.attrs.find((a) => a[0] === an)]);
      const has = vals.every(([, a]) => a);
      const strs = vals.map(([, a]) => a ? a[1] : undefined);
      if (has && strs.every((v) => v === strs[0])) {
        open += strs[0] === null ? ` ${an}` : ` ${an}="${escapeHtml(strs[0])}"`;
        continue;
      }
      if (an === "class") {
        const lists2 = vals.map(([ci, a]) => [ci, (a?.[1] ?? "").split(/\s+/).filter(Boolean)]);
        const first = lists2[0][1];
        let n = 0;
        while (n < first.length && lists2.every(([, l]) => l[n] === first[n]))
          n++;
        const common = first.slice(0, n);
        const k3 = name(`${base}Class`);
        const byCi2 = new Map(lists2.map(([ci, l]) => [ci, l.slice(common.length).join(" ")]));
        set(k3, (ci) => byCi2.get(ci));
        open += ` class="${[...common, `{{${k3}}}`].join(" ")}"`;
        continue;
      }
      if (an !== "value" && strs.every((v) => v === null || v === undefined || v === "")) {
        const k3 = name(`${base}${cap2(camel2(an))}`);
        const byCi2 = new Map(vals.map(([ci, a]) => [ci, !!a]));
        set(k3, (ci) => byCi2.get(ci) ?? false);
        open += `{{#${k3}}} ${an}{{/${k3}}}`;
        continue;
      }
      const k2 = name(`${base}${cap2(camel2(an))}`);
      const byCi = new Map(vals.map(([ci, a]) => [ci, a?.[1] ?? ""]));
      set(k2, (ci) => byCi.get(ci) ?? "");
      if (has) {
        open += ` ${an}="{{${k2}}}"`;
        continue;
      }
      const on = name(`has${cap2(k2)}`);
      const present2 = new Map(vals.map(([ci, a]) => [ci, !!a]));
      set(on, (ci) => present2.get(ci) ?? false);
      open += `{{#${on}}} ${an}="{{${k2}}}"{{/${on}}}`;
    }
    const self = it.proto.self;
    const inner = self || VOID2.has(it.proto.tag) ? "" : mergeLists2(lists.map((_l, ci) => els.get(ci)?.children), values, names, base);
    const body2 = self ? `${open}/>` : VOID2.has(it.proto.tag) ? `${open}>` : `${open}>${inner}</${it.proto.tag}>`;
    if (all) {
      tpl += body2;
      continue;
    }
    const k = name(`show${cap2(base)}`);
    set(k, (ci) => it.members.has(ci));
    tpl += `{{#${k}}}${body2}{{/${k}}}`;
  }
  return tpl;
}
function factor2(rows, axes) {
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r.v)))].sort();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const data = {};
  const axisData = Object.fromEntries(axes.map((a) => [a, {}]));
  const overrides = new Map;
  for (const k of keys) {
    const defined = rows.filter((r) => r.v[k] !== undefined);
    if (defined.every((r) => same(r.v[k], defined[0].v[k]))) {
      data[k] = defined[0].v[k];
      continue;
    }
    let best;
    for (const a of axes) {
      const map = new Map;
      for (const val of new Set(defined.map((r) => r.when[a]))) {
        const counts = new Map;
        for (const r of defined.filter((r2) => r2.when[a] === val))
          counts.set(JSON.stringify(r.v[k]), (counts.get(JSON.stringify(r.v[k])) ?? 0) + 1);
        map.set(val, JSON.parse([...counts].sort((x, y) => y[1] - x[1])[0][0]));
      }
      const hits = defined.filter((r) => same(map.get(r.when[a]), r.v[k])).length;
      if (!best || hits > best.hits)
        best = { axis: a, map, hits };
    }
    for (const [val, x] of best.map)
      (axisData[best.axis][val] ??= {})[k] = x;
    for (const r of defined)
      if (!same(best.map.get(r.when[best.axis]), r.v[k])) {
        const key = JSON.stringify(r.when);
        const o = overrides.get(key) ?? { when: r.when, data: {} };
        o.data[k] = r.v[k];
        overrides.set(key, o);
      }
  }
  return { data, axisData, overrides: [...overrides.values()] };
}
function inferTemplate2(trees, name) {
  const values = trees.map(() => ({}));
  const template = mergeLists2(trees, values, new Set(["slot"]), camel2(name));
  return { template, values: values.map((v) => v ?? {}) };
}
function serializeHtml2(nodes) {
  return nodes.map((n) => {
    if (isText2(n))
      return escapeHtml(n.text);
    if (!isEl2(n))
      return `<!--${n.comment}-->`;
    const attrs = n.attrs.map(([k, v]) => v === null ? ` ${k}` : ` ${k}="${escapeHtml(v)}"`).join("");
    if (n.self)
      return `<${n.tag}${attrs}/>`;
    if (VOID2.has(n.tag))
      return `<${n.tag}${attrs}>`;
    return `<${n.tag}${attrs}>${serializeHtml2(n.children)}</${n.tag}>`;
  }).join("");
}
function shapeCount(template) {
  const shapes = new Set([...template.matchAll(/\{\{#(shape\d+)\}\}/g)].map((m) => m[1])).size;
  return shapes;
}
function unifyComponent(c) {
  const before = shapeCount(c.template);
  const rendered = combos(c);
  const trees = rendered.map((x) => parseHtml2(x.html));
  const { template, values } = inferTemplate2(trees, c.id);
  const axes = [...c.props.map((p) => p.key), c.states.key];
  const f = factor2(rendered.map((x, i) => ({ when: x.when, v: values[i] ?? {} })), axes);
  const propData = Object.fromEntries(c.props.map((p) => [p.key, Object.fromEntries(p.values.map((v) => [v.value, f.axisData[p.key][v.value] ?? {}]))]));
  const stateData = Object.fromEntries(c.states.values.map((v) => [v.value, f.axisData[c.states.key][v.value] ?? {}]));
  const next = {
    ...c,
    template,
    data: Object.keys(f.data).length ? f.data : undefined,
    propData,
    stateData,
    overrides: f.overrides.length ? f.overrides.map((o) => ({ when: o.when, data: o.data, why: "整理模板后保留的组合差异（与 v6 预览一致）" })) : undefined
  };
  if (!next.data)
    delete next.data;
  if (!next.overrides)
    delete next.overrides;
  const after = combos(next);
  const mismatches = rendered.flatMap((x, i) => canonical2(parseHtml2(x.html)) === canonical2(parseHtml2(after[i]?.html ?? "")) ? [] : [x.key]);
  if (expand(next).length !== rendered.length)
    mismatches.push("组合数量变化");
  return { ok: !mismatches.length, component: next, before, after: shapeCount(template), keys: Object.keys(f.data).length + new Set(Object.values(f.axisData).flatMap((x) => Object.values(x).flatMap((d) => Object.keys(d)))).size, mismatches };
}
var isEl2 = (n) => ("tag" in n), isText2 = (n) => ("text" in n), VOID2, decode2 = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&"), firstClass2 = (el) => (el.attrs.find((a) => a[0] === "class")?.[1] ?? "").split(/\s+/).filter(Boolean)[0], camel2 = (s) => s.replace(/[^A-Za-z0-9]+(.)?/g, (_m, c) => c ? c.toUpperCase() : "").replace(/^[A-Z]/, (c) => c.toLowerCase()), cap2 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
var init_unify2 = __esm(() => {
  init_tpl();
  init_combos();
  VOID2 = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
});

// src/core/frameCheck.ts
var exports_frameCheck = {};
__export(exports_frameCheck, {
  previewFiles: () => previewFiles2,
  checkFrames: () => checkFrames2,
  HOSTILE_CSS: () => HOSTILE_CSS2
});
import { existsSync as existsSync14, readdirSync as readdirSync12, statSync as statSync7 } from "node:fs";
import path18 from "node:path";
function previewFiles2(inputs) {
  const out = [];
  const walk3 = (p) => {
    if (!existsSync14(p))
      return;
    if (statSync7(p).isDirectory())
      for (const n of readdirSync12(p).sort())
        walk3(path18.join(p, n));
    else if (p.endsWith(".html"))
      out.push(path18.resolve(p));
  };
  inputs.forEach(walk3);
  return out;
}
async function checkPage(page, file) {
  await page.goto("file://" + file);
  await page.waitForTimeout(150);
  const kind = await page.evaluate(() => !!document.getElementById("ds-preview-data") || !!document.getElementById("pv-data"));
  if (!kind)
    return null;
  const out = [];
  const add = (rule, message) => out.push({ file, rule, message });
  const clean = await page.evaluate(metrics);
  if (!clean) {
    add("F1", "页面没有提供检查接口 window.dsPreview");
    return out;
  }
  const r = await page.evaluate(() => {
    const d = window.dsPreview;
    const combos2 = d.combos().map((k) => Object.fromEntries(k.split("&").map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)])));
    const has = new Set(d.combos());
    const str = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
    const keyOf = (o, keys2) => keys2.map((k) => `${k}=${o[k]}`).join("&");
    const keys = d.combos()[0]?.split("&").map((kv) => kv.slice(0, kv.indexOf("="))) ?? [];
    const f3 = [], f4 = [];
    const listedOk = () => {
      const cur = str(d.current()), last = d.axes().find((a) => a.state)?.key;
      for (const a of d.axes()) {
        const listed = a.options.map((o) => String(o.value)).sort();
        const want = [...new Set(combos2.filter((c) => a.key !== last || keys.every((k) => k === last || c[k] === cur[k])).map((c) => c[a.key]))].sort();
        if (JSON.stringify(listed) !== JSON.stringify(want))
          f3.push(`${keyOf(cur, keys)} 时「${a.key}」列出 ${listed.join("、") || "（无）"}，应为 ${want.join("、")}`);
      }
    };
    listedOk();
    for (const a of d.axes())
      for (const o of a.options) {
        d.pick(a.key, o.value);
        const cur = str(d.current());
        if (cur[a.key] !== String(o.value) || !has.has(keyOf(cur, keys)))
          f4.push(`选「${a.key}=${String(o.value)}」后显示的是 ${keyOf(cur, keys)}`);
        listedOk();
      }
    return { f3: [...new Set(f3)], f4 };
  });
  r.f3.slice(0, 3).forEach((m) => add("F3", m));
  r.f4.slice(0, 3).forEach((m) => add("F4", m));
  await page.goto("file://" + file);
  await page.waitForTimeout(150);
  const base = await page.evaluate(metrics);
  await page.evaluate((css) => {
    const s = document.createElement("style");
    s.textContent = css;
    document.head.append(s);
  }, HOSTILE_CSS2);
  await page.waitForTimeout(50);
  const dirty = await page.evaluate(metrics);
  if (base && dirty) {
    for (const k of Object.keys(base))
      if (base[k] !== dirty[k])
        add("F2", `加入全局样式后 ${k} 变了：${base[k]} → ${dirty[k]}`);
  }
  if (base && !/^(transparent|rgb\(255, 255, 255\))$/.test(base.background))
    add("F5", `预览区背后的底色是 ${base.background}，应为白色或透明`);
  return out;
}
async function checkFrames2(inputs) {
  const browser = await openBrowser();
  if (!browser)
    return;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  let checked = 0;
  const issues = [];
  try {
    for (const f of previewFiles2(inputs)) {
      const r = await checkPage(page, f);
      if (r) {
        checked++;
        issues.push(...r);
      }
    }
  } finally {
    await browser.close();
  }
  return { checked, issues };
}
var HOSTILE_CSS2 = "*,::before,::after{margin:0;padding:0;border:0 solid;font:inherit}html,body{background:rgb(200 0 0);overflow:hidden;min-height:900px;margin:30px;padding:30px}div,span{display:flex;padding:0;margin:0;background:rgb(0 200 0)}label,select,button{display:none}", metrics = () => {
  const d = window.dsPreview;
  if (!d)
    return null;
  const { bar, stage } = d.frame, r = bar.getBoundingClientRect(), s = getComputedStyle(stage);
  const bg = (el) => {
    for (let e = el;e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (c !== "rgba(0, 0, 0, 0)" && c !== "transparent")
        return c;
    }
    return "transparent";
  };
  const sr = stage.getBoundingClientRect();
  return {
    barGap: Math.round(r.top >= sr.bottom - 1 ? r.top - sr.bottom : sr.top - r.bottom),
    barLeft: Math.round(r.left),
    barHeight: Math.round(r.height),
    barWidth: Math.round(r.width),
    stageTop: Math.round(sr.top),
    stageLeft: Math.round(sr.left),
    stagePadding: s.padding,
    background: bg(stage),
    axes: JSON.stringify(d.axes().map((a) => [a.key, a.options.map((o) => String(o.value))]))
  };
};
var init_frameCheck2 = __esm(() => {
  init_renderCheck();
});

// node_modules/pngjs/lib/chunkstream.js
var require_chunkstream = __commonJS((exports, module) => {
  var util = __require("util");
  var Stream = __require("stream");
  var ChunkStream = module.exports = function() {
    Stream.call(this);
    this._buffers = [];
    this._buffered = 0;
    this._reads = [];
    this._paused = false;
    this._encoding = "utf8";
    this.writable = true;
  };
  util.inherits(ChunkStream, Stream);
  ChunkStream.prototype.read = function(length, callback) {
    this._reads.push({
      length: Math.abs(length),
      allowLess: length < 0,
      func: callback
    });
    process.nextTick(function() {
      this._process();
      if (this._paused && this._reads && this._reads.length > 0) {
        this._paused = false;
        this.emit("drain");
      }
    }.bind(this));
  };
  ChunkStream.prototype.write = function(data, encoding) {
    if (!this.writable) {
      this.emit("error", new Error("Stream not writable"));
      return false;
    }
    let dataBuffer;
    if (Buffer.isBuffer(data)) {
      dataBuffer = data;
    } else {
      dataBuffer = Buffer.from(data, encoding || this._encoding);
    }
    this._buffers.push(dataBuffer);
    this._buffered += dataBuffer.length;
    this._process();
    if (this._reads && this._reads.length === 0) {
      this._paused = true;
    }
    return this.writable && !this._paused;
  };
  ChunkStream.prototype.end = function(data, encoding) {
    if (data) {
      this.write(data, encoding);
    }
    this.writable = false;
    if (!this._buffers) {
      return;
    }
    if (this._buffers.length === 0) {
      this._end();
    } else {
      this._buffers.push(null);
      this._process();
    }
  };
  ChunkStream.prototype.destroySoon = ChunkStream.prototype.end;
  ChunkStream.prototype._end = function() {
    if (this._reads.length > 0) {
      this.emit("error", new Error("Unexpected end of input"));
    }
    this.destroy();
  };
  ChunkStream.prototype.destroy = function() {
    if (!this._buffers) {
      return;
    }
    this.writable = false;
    this._reads = null;
    this._buffers = null;
    this.emit("close");
  };
  ChunkStream.prototype._processReadAllowingLess = function(read) {
    this._reads.shift();
    let smallerBuf = this._buffers[0];
    if (smallerBuf.length > read.length) {
      this._buffered -= read.length;
      this._buffers[0] = smallerBuf.slice(read.length);
      read.func.call(this, smallerBuf.slice(0, read.length));
    } else {
      this._buffered -= smallerBuf.length;
      this._buffers.shift();
      read.func.call(this, smallerBuf);
    }
  };
  ChunkStream.prototype._processRead = function(read) {
    this._reads.shift();
    let pos = 0;
    let count = 0;
    let data = Buffer.alloc(read.length);
    while (pos < read.length) {
      let buf = this._buffers[count++];
      let len = Math.min(buf.length, read.length - pos);
      buf.copy(data, pos, 0, len);
      pos += len;
      if (len !== buf.length) {
        this._buffers[--count] = buf.slice(len);
      }
    }
    if (count > 0) {
      this._buffers.splice(0, count);
    }
    this._buffered -= read.length;
    read.func.call(this, data);
  };
  ChunkStream.prototype._process = function() {
    try {
      while (this._buffered > 0 && this._reads && this._reads.length > 0) {
        let read = this._reads[0];
        if (read.allowLess) {
          this._processReadAllowingLess(read);
        } else if (this._buffered >= read.length) {
          this._processRead(read);
        } else {
          break;
        }
      }
      if (this._buffers && !this.writable) {
        this._end();
      }
    } catch (ex) {
      this.emit("error", ex);
    }
  };
});

// node_modules/pngjs/lib/interlace.js
var require_interlace = __commonJS((exports) => {
  var imagePasses = [
    {
      x: [0],
      y: [0]
    },
    {
      x: [4],
      y: [0]
    },
    {
      x: [0, 4],
      y: [4]
    },
    {
      x: [2, 6],
      y: [0, 4]
    },
    {
      x: [0, 2, 4, 6],
      y: [2, 6]
    },
    {
      x: [1, 3, 5, 7],
      y: [0, 2, 4, 6]
    },
    {
      x: [0, 1, 2, 3, 4, 5, 6, 7],
      y: [1, 3, 5, 7]
    }
  ];
  exports.getImagePasses = function(width, height) {
    let images = [];
    let xLeftOver = width % 8;
    let yLeftOver = height % 8;
    let xRepeats = (width - xLeftOver) / 8;
    let yRepeats = (height - yLeftOver) / 8;
    for (let i = 0;i < imagePasses.length; i++) {
      let pass = imagePasses[i];
      let passWidth = xRepeats * pass.x.length;
      let passHeight = yRepeats * pass.y.length;
      for (let j = 0;j < pass.x.length; j++) {
        if (pass.x[j] < xLeftOver) {
          passWidth++;
        } else {
          break;
        }
      }
      for (let j = 0;j < pass.y.length; j++) {
        if (pass.y[j] < yLeftOver) {
          passHeight++;
        } else {
          break;
        }
      }
      if (passWidth > 0 && passHeight > 0) {
        images.push({ width: passWidth, height: passHeight, index: i });
      }
    }
    return images;
  };
  exports.getInterlaceIterator = function(width) {
    return function(x, y, pass) {
      let outerXLeftOver = x % imagePasses[pass].x.length;
      let outerX = (x - outerXLeftOver) / imagePasses[pass].x.length * 8 + imagePasses[pass].x[outerXLeftOver];
      let outerYLeftOver = y % imagePasses[pass].y.length;
      let outerY = (y - outerYLeftOver) / imagePasses[pass].y.length * 8 + imagePasses[pass].y[outerYLeftOver];
      return outerX * 4 + outerY * width * 4;
    };
  };
});

// node_modules/pngjs/lib/paeth-predictor.js
var require_paeth_predictor = __commonJS((exports, module) => {
  module.exports = function paethPredictor(left, above, upLeft) {
    let paeth = left + above - upLeft;
    let pLeft = Math.abs(paeth - left);
    let pAbove = Math.abs(paeth - above);
    let pUpLeft = Math.abs(paeth - upLeft);
    if (pLeft <= pAbove && pLeft <= pUpLeft) {
      return left;
    }
    if (pAbove <= pUpLeft) {
      return above;
    }
    return upLeft;
  };
});

// node_modules/pngjs/lib/filter-parse.js
var require_filter_parse = __commonJS((exports, module) => {
  var interlaceUtils = require_interlace();
  var paethPredictor = require_paeth_predictor();
  function getByteWidth(width, bpp, depth) {
    let byteWidth = width * bpp;
    if (depth !== 8) {
      byteWidth = Math.ceil(byteWidth / (8 / depth));
    }
    return byteWidth;
  }
  var Filter = module.exports = function(bitmapInfo, dependencies) {
    let width = bitmapInfo.width;
    let height = bitmapInfo.height;
    let interlace = bitmapInfo.interlace;
    let bpp = bitmapInfo.bpp;
    let depth = bitmapInfo.depth;
    this.read = dependencies.read;
    this.write = dependencies.write;
    this.complete = dependencies.complete;
    this._imageIndex = 0;
    this._images = [];
    if (interlace) {
      let passes = interlaceUtils.getImagePasses(width, height);
      for (let i = 0;i < passes.length; i++) {
        this._images.push({
          byteWidth: getByteWidth(passes[i].width, bpp, depth),
          height: passes[i].height,
          lineIndex: 0
        });
      }
    } else {
      this._images.push({
        byteWidth: getByteWidth(width, bpp, depth),
        height,
        lineIndex: 0
      });
    }
    if (depth === 8) {
      this._xComparison = bpp;
    } else if (depth === 16) {
      this._xComparison = bpp * 2;
    } else {
      this._xComparison = 1;
    }
  };
  Filter.prototype.start = function() {
    this.read(this._images[this._imageIndex].byteWidth + 1, this._reverseFilterLine.bind(this));
  };
  Filter.prototype._unFilterType1 = function(rawData, unfilteredLine, byteWidth) {
    let xComparison = this._xComparison;
    let xBiggerThan = xComparison - 1;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f1Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
      unfilteredLine[x] = rawByte + f1Left;
    }
  };
  Filter.prototype._unFilterType2 = function(rawData, unfilteredLine, byteWidth) {
    let lastLine = this._lastLine;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f2Up = lastLine ? lastLine[x] : 0;
      unfilteredLine[x] = rawByte + f2Up;
    }
  };
  Filter.prototype._unFilterType3 = function(rawData, unfilteredLine, byteWidth) {
    let xComparison = this._xComparison;
    let xBiggerThan = xComparison - 1;
    let lastLine = this._lastLine;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f3Up = lastLine ? lastLine[x] : 0;
      let f3Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
      let f3Add = Math.floor((f3Left + f3Up) / 2);
      unfilteredLine[x] = rawByte + f3Add;
    }
  };
  Filter.prototype._unFilterType4 = function(rawData, unfilteredLine, byteWidth) {
    let xComparison = this._xComparison;
    let xBiggerThan = xComparison - 1;
    let lastLine = this._lastLine;
    for (let x = 0;x < byteWidth; x++) {
      let rawByte = rawData[1 + x];
      let f4Up = lastLine ? lastLine[x] : 0;
      let f4Left = x > xBiggerThan ? unfilteredLine[x - xComparison] : 0;
      let f4UpLeft = x > xBiggerThan && lastLine ? lastLine[x - xComparison] : 0;
      let f4Add = paethPredictor(f4Left, f4Up, f4UpLeft);
      unfilteredLine[x] = rawByte + f4Add;
    }
  };
  Filter.prototype._reverseFilterLine = function(rawData) {
    let filter = rawData[0];
    let unfilteredLine;
    let currentImage = this._images[this._imageIndex];
    let byteWidth = currentImage.byteWidth;
    if (filter === 0) {
      unfilteredLine = rawData.slice(1, byteWidth + 1);
    } else {
      unfilteredLine = Buffer.alloc(byteWidth);
      switch (filter) {
        case 1:
          this._unFilterType1(rawData, unfilteredLine, byteWidth);
          break;
        case 2:
          this._unFilterType2(rawData, unfilteredLine, byteWidth);
          break;
        case 3:
          this._unFilterType3(rawData, unfilteredLine, byteWidth);
          break;
        case 4:
          this._unFilterType4(rawData, unfilteredLine, byteWidth);
          break;
        default:
          throw new Error("Unrecognised filter type - " + filter);
      }
    }
    this.write(unfilteredLine);
    currentImage.lineIndex++;
    if (currentImage.lineIndex >= currentImage.height) {
      this._lastLine = null;
      this._imageIndex++;
      currentImage = this._images[this._imageIndex];
    } else {
      this._lastLine = unfilteredLine;
    }
    if (currentImage) {
      this.read(currentImage.byteWidth + 1, this._reverseFilterLine.bind(this));
    } else {
      this._lastLine = null;
      this.complete();
    }
  };
});

// node_modules/pngjs/lib/filter-parse-async.js
var require_filter_parse_async = __commonJS((exports, module) => {
  var util = __require("util");
  var ChunkStream = require_chunkstream();
  var Filter = require_filter_parse();
  var FilterAsync = module.exports = function(bitmapInfo) {
    ChunkStream.call(this);
    let buffers = [];
    let that = this;
    this._filter = new Filter(bitmapInfo, {
      read: this.read.bind(this),
      write: function(buffer) {
        buffers.push(buffer);
      },
      complete: function() {
        that.emit("complete", Buffer.concat(buffers));
      }
    });
    this._filter.start();
  };
  util.inherits(FilterAsync, ChunkStream);
});

// node_modules/pngjs/lib/constants.js
var require_constants = __commonJS((exports, module) => {
  module.exports = {
    PNG_SIGNATURE: [137, 80, 78, 71, 13, 10, 26, 10],
    TYPE_IHDR: 1229472850,
    TYPE_IEND: 1229278788,
    TYPE_IDAT: 1229209940,
    TYPE_PLTE: 1347179589,
    TYPE_tRNS: 1951551059,
    TYPE_gAMA: 1732332865,
    COLORTYPE_GRAYSCALE: 0,
    COLORTYPE_PALETTE: 1,
    COLORTYPE_COLOR: 2,
    COLORTYPE_ALPHA: 4,
    COLORTYPE_PALETTE_COLOR: 3,
    COLORTYPE_COLOR_ALPHA: 6,
    COLORTYPE_TO_BPP_MAP: {
      0: 1,
      2: 3,
      3: 1,
      4: 2,
      6: 4
    },
    GAMMA_DIVISION: 1e5
  };
});

// node_modules/pngjs/lib/crc.js
var require_crc = __commonJS((exports, module) => {
  var crcTable = [];
  (function() {
    for (let i = 0;i < 256; i++) {
      let currentCrc = i;
      for (let j = 0;j < 8; j++) {
        if (currentCrc & 1) {
          currentCrc = 3988292384 ^ currentCrc >>> 1;
        } else {
          currentCrc = currentCrc >>> 1;
        }
      }
      crcTable[i] = currentCrc;
    }
  })();
  var CrcCalculator = module.exports = function() {
    this._crc = -1;
  };
  CrcCalculator.prototype.write = function(data) {
    for (let i = 0;i < data.length; i++) {
      this._crc = crcTable[(this._crc ^ data[i]) & 255] ^ this._crc >>> 8;
    }
    return true;
  };
  CrcCalculator.prototype.crc32 = function() {
    return this._crc ^ -1;
  };
  CrcCalculator.crc32 = function(buf) {
    let crc = -1;
    for (let i = 0;i < buf.length; i++) {
      crc = crcTable[(crc ^ buf[i]) & 255] ^ crc >>> 8;
    }
    return crc ^ -1;
  };
});

// node_modules/pngjs/lib/parser.js
var require_parser = __commonJS((exports, module) => {
  var constants = require_constants();
  var CrcCalculator = require_crc();
  var Parser = module.exports = function(options, dependencies) {
    this._options = options;
    options.checkCRC = options.checkCRC !== false;
    this._hasIHDR = false;
    this._hasIEND = false;
    this._emittedHeadersFinished = false;
    this._palette = [];
    this._colorType = 0;
    this._chunks = {};
    this._chunks[constants.TYPE_IHDR] = this._handleIHDR.bind(this);
    this._chunks[constants.TYPE_IEND] = this._handleIEND.bind(this);
    this._chunks[constants.TYPE_IDAT] = this._handleIDAT.bind(this);
    this._chunks[constants.TYPE_PLTE] = this._handlePLTE.bind(this);
    this._chunks[constants.TYPE_tRNS] = this._handleTRNS.bind(this);
    this._chunks[constants.TYPE_gAMA] = this._handleGAMA.bind(this);
    this.read = dependencies.read;
    this.error = dependencies.error;
    this.metadata = dependencies.metadata;
    this.gamma = dependencies.gamma;
    this.transColor = dependencies.transColor;
    this.palette = dependencies.palette;
    this.parsed = dependencies.parsed;
    this.inflateData = dependencies.inflateData;
    this.finished = dependencies.finished;
    this.simpleTransparency = dependencies.simpleTransparency;
    this.headersFinished = dependencies.headersFinished || function() {};
  };
  Parser.prototype.start = function() {
    this.read(constants.PNG_SIGNATURE.length, this._parseSignature.bind(this));
  };
  Parser.prototype._parseSignature = function(data) {
    let signature = constants.PNG_SIGNATURE;
    for (let i = 0;i < signature.length; i++) {
      if (data[i] !== signature[i]) {
        this.error(new Error("Invalid file signature"));
        return;
      }
    }
    this.read(8, this._parseChunkBegin.bind(this));
  };
  Parser.prototype._parseChunkBegin = function(data) {
    let length = data.readUInt32BE(0);
    let type = data.readUInt32BE(4);
    let name = "";
    for (let i = 4;i < 8; i++) {
      name += String.fromCharCode(data[i]);
    }
    let ancillary = Boolean(data[4] & 32);
    if (!this._hasIHDR && type !== constants.TYPE_IHDR) {
      this.error(new Error("Expected IHDR on beggining"));
      return;
    }
    this._crc = new CrcCalculator;
    this._crc.write(Buffer.from(name));
    if (this._chunks[type]) {
      return this._chunks[type](length);
    }
    if (!ancillary) {
      this.error(new Error("Unsupported critical chunk type " + name));
      return;
    }
    this.read(length + 4, this._skipChunk.bind(this));
  };
  Parser.prototype._skipChunk = function() {
    this.read(8, this._parseChunkBegin.bind(this));
  };
  Parser.prototype._handleChunkEnd = function() {
    this.read(4, this._parseChunkEnd.bind(this));
  };
  Parser.prototype._parseChunkEnd = function(data) {
    let fileCrc = data.readInt32BE(0);
    let calcCrc = this._crc.crc32();
    if (this._options.checkCRC && calcCrc !== fileCrc) {
      this.error(new Error("Crc error - " + fileCrc + " - " + calcCrc));
      return;
    }
    if (!this._hasIEND) {
      this.read(8, this._parseChunkBegin.bind(this));
    }
  };
  Parser.prototype._handleIHDR = function(length) {
    this.read(length, this._parseIHDR.bind(this));
  };
  Parser.prototype._parseIHDR = function(data) {
    this._crc.write(data);
    let width = data.readUInt32BE(0);
    let height = data.readUInt32BE(4);
    let depth = data[8];
    let colorType = data[9];
    let compr = data[10];
    let filter = data[11];
    let interlace = data[12];
    if (depth !== 8 && depth !== 4 && depth !== 2 && depth !== 1 && depth !== 16) {
      this.error(new Error("Unsupported bit depth " + depth));
      return;
    }
    if (!(colorType in constants.COLORTYPE_TO_BPP_MAP)) {
      this.error(new Error("Unsupported color type"));
      return;
    }
    if (compr !== 0) {
      this.error(new Error("Unsupported compression method"));
      return;
    }
    if (filter !== 0) {
      this.error(new Error("Unsupported filter method"));
      return;
    }
    if (interlace !== 0 && interlace !== 1) {
      this.error(new Error("Unsupported interlace method"));
      return;
    }
    this._colorType = colorType;
    let bpp = constants.COLORTYPE_TO_BPP_MAP[this._colorType];
    this._hasIHDR = true;
    this.metadata({
      width,
      height,
      depth,
      interlace: Boolean(interlace),
      palette: Boolean(colorType & constants.COLORTYPE_PALETTE),
      color: Boolean(colorType & constants.COLORTYPE_COLOR),
      alpha: Boolean(colorType & constants.COLORTYPE_ALPHA),
      bpp,
      colorType
    });
    this._handleChunkEnd();
  };
  Parser.prototype._handlePLTE = function(length) {
    this.read(length, this._parsePLTE.bind(this));
  };
  Parser.prototype._parsePLTE = function(data) {
    this._crc.write(data);
    let entries = Math.floor(data.length / 3);
    for (let i = 0;i < entries; i++) {
      this._palette.push([data[i * 3], data[i * 3 + 1], data[i * 3 + 2], 255]);
    }
    this.palette(this._palette);
    this._handleChunkEnd();
  };
  Parser.prototype._handleTRNS = function(length) {
    this.simpleTransparency();
    this.read(length, this._parseTRNS.bind(this));
  };
  Parser.prototype._parseTRNS = function(data) {
    this._crc.write(data);
    if (this._colorType === constants.COLORTYPE_PALETTE_COLOR) {
      if (this._palette.length === 0) {
        this.error(new Error("Transparency chunk must be after palette"));
        return;
      }
      if (data.length > this._palette.length) {
        this.error(new Error("More transparent colors than palette size"));
        return;
      }
      for (let i = 0;i < data.length; i++) {
        this._palette[i][3] = data[i];
      }
      this.palette(this._palette);
    }
    if (this._colorType === constants.COLORTYPE_GRAYSCALE) {
      this.transColor([data.readUInt16BE(0)]);
    }
    if (this._colorType === constants.COLORTYPE_COLOR) {
      this.transColor([
        data.readUInt16BE(0),
        data.readUInt16BE(2),
        data.readUInt16BE(4)
      ]);
    }
    this._handleChunkEnd();
  };
  Parser.prototype._handleGAMA = function(length) {
    this.read(length, this._parseGAMA.bind(this));
  };
  Parser.prototype._parseGAMA = function(data) {
    this._crc.write(data);
    this.gamma(data.readUInt32BE(0) / constants.GAMMA_DIVISION);
    this._handleChunkEnd();
  };
  Parser.prototype._handleIDAT = function(length) {
    if (!this._emittedHeadersFinished) {
      this._emittedHeadersFinished = true;
      this.headersFinished();
    }
    this.read(-length, this._parseIDAT.bind(this, length));
  };
  Parser.prototype._parseIDAT = function(length, data) {
    this._crc.write(data);
    if (this._colorType === constants.COLORTYPE_PALETTE_COLOR && this._palette.length === 0) {
      throw new Error("Expected palette not found");
    }
    this.inflateData(data);
    let leftOverLength = length - data.length;
    if (leftOverLength > 0) {
      this._handleIDAT(leftOverLength);
    } else {
      this._handleChunkEnd();
    }
  };
  Parser.prototype._handleIEND = function(length) {
    this.read(length, this._parseIEND.bind(this));
  };
  Parser.prototype._parseIEND = function(data) {
    this._crc.write(data);
    this._hasIEND = true;
    this._handleChunkEnd();
    if (this.finished) {
      this.finished();
    }
  };
});

// node_modules/pngjs/lib/bitmapper.js
var require_bitmapper = __commonJS((exports) => {
  var interlaceUtils = require_interlace();
  var pixelBppMapper = [
    function() {},
    function(pxData, data, pxPos, rawPos) {
      if (rawPos === data.length) {
        throw new Error("Ran out of data");
      }
      let pixel = data[rawPos];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = 255;
    },
    function(pxData, data, pxPos, rawPos) {
      if (rawPos + 1 >= data.length) {
        throw new Error("Ran out of data");
      }
      let pixel = data[rawPos];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = data[rawPos + 1];
    },
    function(pxData, data, pxPos, rawPos) {
      if (rawPos + 2 >= data.length) {
        throw new Error("Ran out of data");
      }
      pxData[pxPos] = data[rawPos];
      pxData[pxPos + 1] = data[rawPos + 1];
      pxData[pxPos + 2] = data[rawPos + 2];
      pxData[pxPos + 3] = 255;
    },
    function(pxData, data, pxPos, rawPos) {
      if (rawPos + 3 >= data.length) {
        throw new Error("Ran out of data");
      }
      pxData[pxPos] = data[rawPos];
      pxData[pxPos + 1] = data[rawPos + 1];
      pxData[pxPos + 2] = data[rawPos + 2];
      pxData[pxPos + 3] = data[rawPos + 3];
    }
  ];
  var pixelBppCustomMapper = [
    function() {},
    function(pxData, pixelData, pxPos, maxBit) {
      let pixel = pixelData[0];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = maxBit;
    },
    function(pxData, pixelData, pxPos) {
      let pixel = pixelData[0];
      pxData[pxPos] = pixel;
      pxData[pxPos + 1] = pixel;
      pxData[pxPos + 2] = pixel;
      pxData[pxPos + 3] = pixelData[1];
    },
    function(pxData, pixelData, pxPos, maxBit) {
      pxData[pxPos] = pixelData[0];
      pxData[pxPos + 1] = pixelData[1];
      pxData[pxPos + 2] = pixelData[2];
      pxData[pxPos + 3] = maxBit;
    },
    function(pxData, pixelData, pxPos) {
      pxData[pxPos] = pixelData[0];
      pxData[pxPos + 1] = pixelData[1];
      pxData[pxPos + 2] = pixelData[2];
      pxData[pxPos + 3] = pixelData[3];
    }
  ];
  function bitRetriever(data, depth) {
    let leftOver = [];
    let i = 0;
    function split() {
      if (i === data.length) {
        throw new Error("Ran out of data");
      }
      let byte = data[i];
      i++;
      let byte8, byte7, byte6, byte5, byte4, byte3, byte2, byte1;
      switch (depth) {
        default:
          throw new Error("unrecognised depth");
        case 16:
          byte2 = data[i];
          i++;
          leftOver.push((byte << 8) + byte2);
          break;
        case 4:
          byte2 = byte & 15;
          byte1 = byte >> 4;
          leftOver.push(byte1, byte2);
          break;
        case 2:
          byte4 = byte & 3;
          byte3 = byte >> 2 & 3;
          byte2 = byte >> 4 & 3;
          byte1 = byte >> 6 & 3;
          leftOver.push(byte1, byte2, byte3, byte4);
          break;
        case 1:
          byte8 = byte & 1;
          byte7 = byte >> 1 & 1;
          byte6 = byte >> 2 & 1;
          byte5 = byte >> 3 & 1;
          byte4 = byte >> 4 & 1;
          byte3 = byte >> 5 & 1;
          byte2 = byte >> 6 & 1;
          byte1 = byte >> 7 & 1;
          leftOver.push(byte1, byte2, byte3, byte4, byte5, byte6, byte7, byte8);
          break;
      }
    }
    return {
      get: function(count) {
        while (leftOver.length < count) {
          split();
        }
        let returner = leftOver.slice(0, count);
        leftOver = leftOver.slice(count);
        return returner;
      },
      resetAfterLine: function() {
        leftOver.length = 0;
      },
      end: function() {
        if (i !== data.length) {
          throw new Error("extra data found");
        }
      }
    };
  }
  function mapImage8Bit(image, pxData, getPxPos, bpp, data, rawPos) {
    let imageWidth = image.width;
    let imageHeight = image.height;
    let imagePass = image.index;
    for (let y = 0;y < imageHeight; y++) {
      for (let x = 0;x < imageWidth; x++) {
        let pxPos = getPxPos(x, y, imagePass);
        pixelBppMapper[bpp](pxData, data, pxPos, rawPos);
        rawPos += bpp;
      }
    }
    return rawPos;
  }
  function mapImageCustomBit(image, pxData, getPxPos, bpp, bits, maxBit) {
    let imageWidth = image.width;
    let imageHeight = image.height;
    let imagePass = image.index;
    for (let y = 0;y < imageHeight; y++) {
      for (let x = 0;x < imageWidth; x++) {
        let pixelData = bits.get(bpp);
        let pxPos = getPxPos(x, y, imagePass);
        pixelBppCustomMapper[bpp](pxData, pixelData, pxPos, maxBit);
      }
      bits.resetAfterLine();
    }
  }
  exports.dataToBitMap = function(data, bitmapInfo) {
    let width = bitmapInfo.width;
    let height = bitmapInfo.height;
    let depth = bitmapInfo.depth;
    let bpp = bitmapInfo.bpp;
    let interlace = bitmapInfo.interlace;
    let bits;
    if (depth !== 8) {
      bits = bitRetriever(data, depth);
    }
    let pxData;
    if (depth <= 8) {
      pxData = Buffer.alloc(width * height * 4);
    } else {
      pxData = new Uint16Array(width * height * 4);
    }
    let maxBit = Math.pow(2, depth) - 1;
    let rawPos = 0;
    let images;
    let getPxPos;
    if (interlace) {
      images = interlaceUtils.getImagePasses(width, height);
      getPxPos = interlaceUtils.getInterlaceIterator(width, height);
    } else {
      let nonInterlacedPxPos = 0;
      getPxPos = function() {
        let returner = nonInterlacedPxPos;
        nonInterlacedPxPos += 4;
        return returner;
      };
      images = [{ width, height }];
    }
    for (let imageIndex = 0;imageIndex < images.length; imageIndex++) {
      if (depth === 8) {
        rawPos = mapImage8Bit(images[imageIndex], pxData, getPxPos, bpp, data, rawPos);
      } else {
        mapImageCustomBit(images[imageIndex], pxData, getPxPos, bpp, bits, maxBit);
      }
    }
    if (depth === 8) {
      if (rawPos !== data.length) {
        throw new Error("extra data found");
      }
    } else {
      bits.end();
    }
    return pxData;
  };
});

// node_modules/pngjs/lib/format-normaliser.js
var require_format_normaliser = __commonJS((exports, module) => {
  function dePalette(indata, outdata, width, height, palette) {
    let pxPos = 0;
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        let color = palette[indata[pxPos]];
        if (!color) {
          throw new Error("index " + indata[pxPos] + " not in palette");
        }
        for (let i = 0;i < 4; i++) {
          outdata[pxPos + i] = color[i];
        }
        pxPos += 4;
      }
    }
  }
  function replaceTransparentColor(indata, outdata, width, height, transColor) {
    let pxPos = 0;
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        let makeTrans = false;
        if (transColor.length === 1) {
          if (transColor[0] === indata[pxPos]) {
            makeTrans = true;
          }
        } else if (transColor[0] === indata[pxPos] && transColor[1] === indata[pxPos + 1] && transColor[2] === indata[pxPos + 2]) {
          makeTrans = true;
        }
        if (makeTrans) {
          for (let i = 0;i < 4; i++) {
            outdata[pxPos + i] = 0;
          }
        }
        pxPos += 4;
      }
    }
  }
  function scaleDepth(indata, outdata, width, height, depth) {
    let maxOutSample = 255;
    let maxInSample = Math.pow(2, depth) - 1;
    let pxPos = 0;
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        for (let i = 0;i < 4; i++) {
          outdata[pxPos + i] = Math.floor(indata[pxPos + i] * maxOutSample / maxInSample + 0.5);
        }
        pxPos += 4;
      }
    }
  }
  module.exports = function(indata, imageData, skipRescale = false) {
    let depth = imageData.depth;
    let width = imageData.width;
    let height = imageData.height;
    let colorType = imageData.colorType;
    let transColor = imageData.transColor;
    let palette = imageData.palette;
    let outdata = indata;
    if (colorType === 3) {
      dePalette(indata, outdata, width, height, palette);
    } else {
      if (transColor) {
        replaceTransparentColor(indata, outdata, width, height, transColor);
      }
      if (depth !== 8 && !skipRescale) {
        if (depth === 16) {
          outdata = Buffer.alloc(width * height * 4);
        }
        scaleDepth(indata, outdata, width, height, depth);
      }
    }
    return outdata;
  };
});

// node_modules/pngjs/lib/parser-async.js
var require_parser_async = __commonJS((exports, module) => {
  var util = __require("util");
  var zlib = __require("zlib");
  var ChunkStream = require_chunkstream();
  var FilterAsync = require_filter_parse_async();
  var Parser = require_parser();
  var bitmapper = require_bitmapper();
  var formatNormaliser = require_format_normaliser();
  var ParserAsync = module.exports = function(options) {
    ChunkStream.call(this);
    this._parser = new Parser(options, {
      read: this.read.bind(this),
      error: this._handleError.bind(this),
      metadata: this._handleMetaData.bind(this),
      gamma: this.emit.bind(this, "gamma"),
      palette: this._handlePalette.bind(this),
      transColor: this._handleTransColor.bind(this),
      finished: this._finished.bind(this),
      inflateData: this._inflateData.bind(this),
      simpleTransparency: this._simpleTransparency.bind(this),
      headersFinished: this._headersFinished.bind(this)
    });
    this._options = options;
    this.writable = true;
    this._parser.start();
  };
  util.inherits(ParserAsync, ChunkStream);
  ParserAsync.prototype._handleError = function(err) {
    this.emit("error", err);
    this.writable = false;
    this.destroy();
    if (this._inflate && this._inflate.destroy) {
      this._inflate.destroy();
    }
    if (this._filter) {
      this._filter.destroy();
      this._filter.on("error", function() {});
    }
    this.errord = true;
  };
  ParserAsync.prototype._inflateData = function(data) {
    if (!this._inflate) {
      if (this._bitmapInfo.interlace) {
        this._inflate = zlib.createInflate();
        this._inflate.on("error", this.emit.bind(this, "error"));
        this._filter.on("complete", this._complete.bind(this));
        this._inflate.pipe(this._filter);
      } else {
        let rowSize = (this._bitmapInfo.width * this._bitmapInfo.bpp * this._bitmapInfo.depth + 7 >> 3) + 1;
        let imageSize = rowSize * this._bitmapInfo.height;
        let chunkSize = Math.max(imageSize, zlib.Z_MIN_CHUNK);
        this._inflate = zlib.createInflate({ chunkSize });
        let leftToInflate = imageSize;
        let emitError = this.emit.bind(this, "error");
        this._inflate.on("error", function(err) {
          if (!leftToInflate) {
            return;
          }
          emitError(err);
        });
        this._filter.on("complete", this._complete.bind(this));
        let filterWrite = this._filter.write.bind(this._filter);
        this._inflate.on("data", function(chunk) {
          if (!leftToInflate) {
            return;
          }
          if (chunk.length > leftToInflate) {
            chunk = chunk.slice(0, leftToInflate);
          }
          leftToInflate -= chunk.length;
          filterWrite(chunk);
        });
        this._inflate.on("end", this._filter.end.bind(this._filter));
      }
    }
    this._inflate.write(data);
  };
  ParserAsync.prototype._handleMetaData = function(metaData) {
    this._metaData = metaData;
    this._bitmapInfo = Object.create(metaData);
    this._filter = new FilterAsync(this._bitmapInfo);
  };
  ParserAsync.prototype._handleTransColor = function(transColor) {
    this._bitmapInfo.transColor = transColor;
  };
  ParserAsync.prototype._handlePalette = function(palette) {
    this._bitmapInfo.palette = palette;
  };
  ParserAsync.prototype._simpleTransparency = function() {
    this._metaData.alpha = true;
  };
  ParserAsync.prototype._headersFinished = function() {
    this.emit("metadata", this._metaData);
  };
  ParserAsync.prototype._finished = function() {
    if (this.errord) {
      return;
    }
    if (!this._inflate) {
      this.emit("error", "No Inflate block");
    } else {
      this._inflate.end();
    }
  };
  ParserAsync.prototype._complete = function(filteredData) {
    if (this.errord) {
      return;
    }
    let normalisedBitmapData;
    try {
      let bitmapData = bitmapper.dataToBitMap(filteredData, this._bitmapInfo);
      normalisedBitmapData = formatNormaliser(bitmapData, this._bitmapInfo, this._options.skipRescale);
      bitmapData = null;
    } catch (ex) {
      this._handleError(ex);
      return;
    }
    this.emit("parsed", normalisedBitmapData);
  };
});

// node_modules/pngjs/lib/bitpacker.js
var require_bitpacker = __commonJS((exports, module) => {
  var constants = require_constants();
  module.exports = function(dataIn, width, height, options) {
    let outHasAlpha = [constants.COLORTYPE_COLOR_ALPHA, constants.COLORTYPE_ALPHA].indexOf(options.colorType) !== -1;
    if (options.colorType === options.inputColorType) {
      let bigEndian = function() {
        let buffer = new ArrayBuffer(2);
        new DataView(buffer).setInt16(0, 256, true);
        return new Int16Array(buffer)[0] !== 256;
      }();
      if (options.bitDepth === 8 || options.bitDepth === 16 && bigEndian) {
        return dataIn;
      }
    }
    let data = options.bitDepth !== 16 ? dataIn : new Uint16Array(dataIn.buffer);
    let maxValue = 255;
    let inBpp = constants.COLORTYPE_TO_BPP_MAP[options.inputColorType];
    if (inBpp === 4 && !options.inputHasAlpha) {
      inBpp = 3;
    }
    let outBpp = constants.COLORTYPE_TO_BPP_MAP[options.colorType];
    if (options.bitDepth === 16) {
      maxValue = 65535;
      outBpp *= 2;
    }
    let outData = Buffer.alloc(width * height * outBpp);
    let inIndex = 0;
    let outIndex = 0;
    let bgColor = options.bgColor || {};
    if (bgColor.red === undefined) {
      bgColor.red = maxValue;
    }
    if (bgColor.green === undefined) {
      bgColor.green = maxValue;
    }
    if (bgColor.blue === undefined) {
      bgColor.blue = maxValue;
    }
    function getRGBA() {
      let red;
      let green;
      let blue;
      let alpha = maxValue;
      switch (options.inputColorType) {
        case constants.COLORTYPE_COLOR_ALPHA:
          alpha = data[inIndex + 3];
          red = data[inIndex];
          green = data[inIndex + 1];
          blue = data[inIndex + 2];
          break;
        case constants.COLORTYPE_COLOR:
          red = data[inIndex];
          green = data[inIndex + 1];
          blue = data[inIndex + 2];
          break;
        case constants.COLORTYPE_ALPHA:
          alpha = data[inIndex + 1];
          red = data[inIndex];
          green = red;
          blue = red;
          break;
        case constants.COLORTYPE_GRAYSCALE:
          red = data[inIndex];
          green = red;
          blue = red;
          break;
        default:
          throw new Error("input color type:" + options.inputColorType + " is not supported at present");
      }
      if (options.inputHasAlpha) {
        if (!outHasAlpha) {
          alpha /= maxValue;
          red = Math.min(Math.max(Math.round((1 - alpha) * bgColor.red + alpha * red), 0), maxValue);
          green = Math.min(Math.max(Math.round((1 - alpha) * bgColor.green + alpha * green), 0), maxValue);
          blue = Math.min(Math.max(Math.round((1 - alpha) * bgColor.blue + alpha * blue), 0), maxValue);
        }
      }
      return { red, green, blue, alpha };
    }
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        let rgba = getRGBA(data, inIndex);
        switch (options.colorType) {
          case constants.COLORTYPE_COLOR_ALPHA:
          case constants.COLORTYPE_COLOR:
            if (options.bitDepth === 8) {
              outData[outIndex] = rgba.red;
              outData[outIndex + 1] = rgba.green;
              outData[outIndex + 2] = rgba.blue;
              if (outHasAlpha) {
                outData[outIndex + 3] = rgba.alpha;
              }
            } else {
              outData.writeUInt16BE(rgba.red, outIndex);
              outData.writeUInt16BE(rgba.green, outIndex + 2);
              outData.writeUInt16BE(rgba.blue, outIndex + 4);
              if (outHasAlpha) {
                outData.writeUInt16BE(rgba.alpha, outIndex + 6);
              }
            }
            break;
          case constants.COLORTYPE_ALPHA:
          case constants.COLORTYPE_GRAYSCALE: {
            let grayscale = (rgba.red + rgba.green + rgba.blue) / 3;
            if (options.bitDepth === 8) {
              outData[outIndex] = grayscale;
              if (outHasAlpha) {
                outData[outIndex + 1] = rgba.alpha;
              }
            } else {
              outData.writeUInt16BE(grayscale, outIndex);
              if (outHasAlpha) {
                outData.writeUInt16BE(rgba.alpha, outIndex + 2);
              }
            }
            break;
          }
          default:
            throw new Error("unrecognised color Type " + options.colorType);
        }
        inIndex += inBpp;
        outIndex += outBpp;
      }
    }
    return outData;
  };
});

// node_modules/pngjs/lib/filter-pack.js
var require_filter_pack = __commonJS((exports, module) => {
  var paethPredictor = require_paeth_predictor();
  function filterNone(pxData, pxPos, byteWidth, rawData, rawPos) {
    for (let x = 0;x < byteWidth; x++) {
      rawData[rawPos + x] = pxData[pxPos + x];
    }
  }
  function filterSumNone(pxData, pxPos, byteWidth) {
    let sum = 0;
    let length = pxPos + byteWidth;
    for (let i = pxPos;i < length; i++) {
      sum += Math.abs(pxData[i]);
    }
    return sum;
  }
  function filterSub(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let val = pxData[pxPos + x] - left;
      rawData[rawPos + x] = val;
    }
  }
  function filterSumSub(pxData, pxPos, byteWidth, bpp) {
    let sum = 0;
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let val = pxData[pxPos + x] - left;
      sum += Math.abs(val);
    }
    return sum;
  }
  function filterUp(pxData, pxPos, byteWidth, rawData, rawPos) {
    for (let x = 0;x < byteWidth; x++) {
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let val = pxData[pxPos + x] - up;
      rawData[rawPos + x] = val;
    }
  }
  function filterSumUp(pxData, pxPos, byteWidth) {
    let sum = 0;
    let length = pxPos + byteWidth;
    for (let x = pxPos;x < length; x++) {
      let up = pxPos > 0 ? pxData[x - byteWidth] : 0;
      let val = pxData[x] - up;
      sum += Math.abs(val);
    }
    return sum;
  }
  function filterAvg(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let val = pxData[pxPos + x] - (left + up >> 1);
      rawData[rawPos + x] = val;
    }
  }
  function filterSumAvg(pxData, pxPos, byteWidth, bpp) {
    let sum = 0;
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let val = pxData[pxPos + x] - (left + up >> 1);
      sum += Math.abs(val);
    }
    return sum;
  }
  function filterPaeth(pxData, pxPos, byteWidth, rawData, rawPos, bpp) {
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
      let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
      rawData[rawPos + x] = val;
    }
  }
  function filterSumPaeth(pxData, pxPos, byteWidth, bpp) {
    let sum = 0;
    for (let x = 0;x < byteWidth; x++) {
      let left = x >= bpp ? pxData[pxPos + x - bpp] : 0;
      let up = pxPos > 0 ? pxData[pxPos + x - byteWidth] : 0;
      let upleft = pxPos > 0 && x >= bpp ? pxData[pxPos + x - (byteWidth + bpp)] : 0;
      let val = pxData[pxPos + x] - paethPredictor(left, up, upleft);
      sum += Math.abs(val);
    }
    return sum;
  }
  var filters = {
    0: filterNone,
    1: filterSub,
    2: filterUp,
    3: filterAvg,
    4: filterPaeth
  };
  var filterSums = {
    0: filterSumNone,
    1: filterSumSub,
    2: filterSumUp,
    3: filterSumAvg,
    4: filterSumPaeth
  };
  module.exports = function(pxData, width, height, options, bpp) {
    let filterTypes;
    if (!("filterType" in options) || options.filterType === -1) {
      filterTypes = [0, 1, 2, 3, 4];
    } else if (typeof options.filterType === "number") {
      filterTypes = [options.filterType];
    } else {
      throw new Error("unrecognised filter types");
    }
    if (options.bitDepth === 16) {
      bpp *= 2;
    }
    let byteWidth = width * bpp;
    let rawPos = 0;
    let pxPos = 0;
    let rawData = Buffer.alloc((byteWidth + 1) * height);
    let sel = filterTypes[0];
    for (let y = 0;y < height; y++) {
      if (filterTypes.length > 1) {
        let min = Infinity;
        for (let i = 0;i < filterTypes.length; i++) {
          let sum = filterSums[filterTypes[i]](pxData, pxPos, byteWidth, bpp);
          if (sum < min) {
            sel = filterTypes[i];
            min = sum;
          }
        }
      }
      rawData[rawPos] = sel;
      rawPos++;
      filters[sel](pxData, pxPos, byteWidth, rawData, rawPos, bpp);
      rawPos += byteWidth;
      pxPos += byteWidth;
    }
    return rawData;
  };
});

// node_modules/pngjs/lib/packer.js
var require_packer = __commonJS((exports, module) => {
  var constants = require_constants();
  var CrcStream = require_crc();
  var bitPacker = require_bitpacker();
  var filter = require_filter_pack();
  var zlib = __require("zlib");
  var Packer = module.exports = function(options) {
    this._options = options;
    options.deflateChunkSize = options.deflateChunkSize || 32 * 1024;
    options.deflateLevel = options.deflateLevel != null ? options.deflateLevel : 9;
    options.deflateStrategy = options.deflateStrategy != null ? options.deflateStrategy : 3;
    options.inputHasAlpha = options.inputHasAlpha != null ? options.inputHasAlpha : true;
    options.deflateFactory = options.deflateFactory || zlib.createDeflate;
    options.bitDepth = options.bitDepth || 8;
    options.colorType = typeof options.colorType === "number" ? options.colorType : constants.COLORTYPE_COLOR_ALPHA;
    options.inputColorType = typeof options.inputColorType === "number" ? options.inputColorType : constants.COLORTYPE_COLOR_ALPHA;
    if ([
      constants.COLORTYPE_GRAYSCALE,
      constants.COLORTYPE_COLOR,
      constants.COLORTYPE_COLOR_ALPHA,
      constants.COLORTYPE_ALPHA
    ].indexOf(options.colorType) === -1) {
      throw new Error("option color type:" + options.colorType + " is not supported at present");
    }
    if ([
      constants.COLORTYPE_GRAYSCALE,
      constants.COLORTYPE_COLOR,
      constants.COLORTYPE_COLOR_ALPHA,
      constants.COLORTYPE_ALPHA
    ].indexOf(options.inputColorType) === -1) {
      throw new Error("option input color type:" + options.inputColorType + " is not supported at present");
    }
    if (options.bitDepth !== 8 && options.bitDepth !== 16) {
      throw new Error("option bit depth:" + options.bitDepth + " is not supported at present");
    }
  };
  Packer.prototype.getDeflateOptions = function() {
    return {
      chunkSize: this._options.deflateChunkSize,
      level: this._options.deflateLevel,
      strategy: this._options.deflateStrategy
    };
  };
  Packer.prototype.createDeflate = function() {
    return this._options.deflateFactory(this.getDeflateOptions());
  };
  Packer.prototype.filterData = function(data, width, height) {
    let packedData = bitPacker(data, width, height, this._options);
    let bpp = constants.COLORTYPE_TO_BPP_MAP[this._options.colorType];
    let filteredData = filter(packedData, width, height, this._options, bpp);
    return filteredData;
  };
  Packer.prototype._packChunk = function(type, data) {
    let len = data ? data.length : 0;
    let buf = Buffer.alloc(len + 12);
    buf.writeUInt32BE(len, 0);
    buf.writeUInt32BE(type, 4);
    if (data) {
      data.copy(buf, 8);
    }
    buf.writeInt32BE(CrcStream.crc32(buf.slice(4, buf.length - 4)), buf.length - 4);
    return buf;
  };
  Packer.prototype.packGAMA = function(gamma) {
    let buf = Buffer.alloc(4);
    buf.writeUInt32BE(Math.floor(gamma * constants.GAMMA_DIVISION), 0);
    return this._packChunk(constants.TYPE_gAMA, buf);
  };
  Packer.prototype.packIHDR = function(width, height) {
    let buf = Buffer.alloc(13);
    buf.writeUInt32BE(width, 0);
    buf.writeUInt32BE(height, 4);
    buf[8] = this._options.bitDepth;
    buf[9] = this._options.colorType;
    buf[10] = 0;
    buf[11] = 0;
    buf[12] = 0;
    return this._packChunk(constants.TYPE_IHDR, buf);
  };
  Packer.prototype.packIDAT = function(data) {
    return this._packChunk(constants.TYPE_IDAT, data);
  };
  Packer.prototype.packIEND = function() {
    return this._packChunk(constants.TYPE_IEND, null);
  };
});

// node_modules/pngjs/lib/packer-async.js
var require_packer_async = __commonJS((exports, module) => {
  var util = __require("util");
  var Stream = __require("stream");
  var constants = require_constants();
  var Packer = require_packer();
  var PackerAsync = module.exports = function(opt) {
    Stream.call(this);
    let options = opt || {};
    this._packer = new Packer(options);
    this._deflate = this._packer.createDeflate();
    this.readable = true;
  };
  util.inherits(PackerAsync, Stream);
  PackerAsync.prototype.pack = function(data, width, height, gamma) {
    this.emit("data", Buffer.from(constants.PNG_SIGNATURE));
    this.emit("data", this._packer.packIHDR(width, height));
    if (gamma) {
      this.emit("data", this._packer.packGAMA(gamma));
    }
    let filteredData = this._packer.filterData(data, width, height);
    this._deflate.on("error", this.emit.bind(this, "error"));
    this._deflate.on("data", function(compressedData) {
      this.emit("data", this._packer.packIDAT(compressedData));
    }.bind(this));
    this._deflate.on("end", function() {
      this.emit("data", this._packer.packIEND());
      this.emit("end");
    }.bind(this));
    this._deflate.end(filteredData);
  };
});

// node_modules/pngjs/lib/sync-inflate.js
var require_sync_inflate = __commonJS((exports, module) => {
  var assert = __require("assert").ok;
  var zlib = __require("zlib");
  var util = __require("util");
  var kMaxLength = __require("buffer").kMaxLength;
  function Inflate(opts) {
    if (!(this instanceof Inflate)) {
      return new Inflate(opts);
    }
    if (opts && opts.chunkSize < zlib.Z_MIN_CHUNK) {
      opts.chunkSize = zlib.Z_MIN_CHUNK;
    }
    zlib.Inflate.call(this, opts);
    this._offset = this._offset === undefined ? this._outOffset : this._offset;
    this._buffer = this._buffer || this._outBuffer;
    if (opts && opts.maxLength != null) {
      this._maxLength = opts.maxLength;
    }
  }
  function createInflate(opts) {
    return new Inflate(opts);
  }
  function _close(engine, callback) {
    if (callback) {
      process.nextTick(callback);
    }
    if (!engine._handle) {
      return;
    }
    engine._handle.close();
    engine._handle = null;
  }
  Inflate.prototype._processChunk = function(chunk, flushFlag, asyncCb) {
    if (typeof asyncCb === "function") {
      return zlib.Inflate._processChunk.call(this, chunk, flushFlag, asyncCb);
    }
    let self = this;
    let availInBefore = chunk && chunk.length;
    let availOutBefore = this._chunkSize - this._offset;
    let leftToInflate = this._maxLength;
    let inOff = 0;
    let buffers = [];
    let nread = 0;
    let error;
    this.on("error", function(err) {
      error = err;
    });
    function handleChunk(availInAfter, availOutAfter) {
      if (self._hadError) {
        return;
      }
      let have = availOutBefore - availOutAfter;
      assert(have >= 0, "have should not go down");
      if (have > 0) {
        let out = self._buffer.slice(self._offset, self._offset + have);
        self._offset += have;
        if (out.length > leftToInflate) {
          out = out.slice(0, leftToInflate);
        }
        buffers.push(out);
        nread += out.length;
        leftToInflate -= out.length;
        if (leftToInflate === 0) {
          return false;
        }
      }
      if (availOutAfter === 0 || self._offset >= self._chunkSize) {
        availOutBefore = self._chunkSize;
        self._offset = 0;
        self._buffer = Buffer.allocUnsafe(self._chunkSize);
      }
      if (availOutAfter === 0) {
        inOff += availInBefore - availInAfter;
        availInBefore = availInAfter;
        return true;
      }
      return false;
    }
    assert(this._handle, "zlib binding closed");
    let res;
    do {
      res = this._handle.writeSync(flushFlag, chunk, inOff, availInBefore, this._buffer, this._offset, availOutBefore);
      res = res || this._writeState;
    } while (!this._hadError && handleChunk(res[0], res[1]));
    if (this._hadError) {
      throw error;
    }
    if (nread >= kMaxLength) {
      _close(this);
      throw new RangeError("Cannot create final Buffer. It would be larger than 0x" + kMaxLength.toString(16) + " bytes");
    }
    let buf = Buffer.concat(buffers, nread);
    _close(this);
    return buf;
  };
  util.inherits(Inflate, zlib.Inflate);
  function zlibBufferSync(engine, buffer) {
    if (typeof buffer === "string") {
      buffer = Buffer.from(buffer);
    }
    if (!(buffer instanceof Buffer)) {
      throw new TypeError("Not a string or buffer");
    }
    let flushFlag = engine._finishFlushFlag;
    if (flushFlag == null) {
      flushFlag = zlib.Z_FINISH;
    }
    return engine._processChunk(buffer, flushFlag);
  }
  function inflateSync(buffer, opts) {
    return zlibBufferSync(new Inflate(opts), buffer);
  }
  module.exports = exports = inflateSync;
  exports.Inflate = Inflate;
  exports.createInflate = createInflate;
  exports.inflateSync = inflateSync;
});

// node_modules/pngjs/lib/sync-reader.js
var require_sync_reader = __commonJS((exports, module) => {
  var SyncReader = module.exports = function(buffer) {
    this._buffer = buffer;
    this._reads = [];
  };
  SyncReader.prototype.read = function(length, callback) {
    this._reads.push({
      length: Math.abs(length),
      allowLess: length < 0,
      func: callback
    });
  };
  SyncReader.prototype.process = function() {
    while (this._reads.length > 0 && this._buffer.length) {
      let read = this._reads[0];
      if (this._buffer.length && (this._buffer.length >= read.length || read.allowLess)) {
        this._reads.shift();
        let buf = this._buffer;
        this._buffer = buf.slice(read.length);
        read.func.call(this, buf.slice(0, read.length));
      } else {
        break;
      }
    }
    if (this._reads.length > 0) {
      throw new Error("There are some read requests waitng on finished stream");
    }
    if (this._buffer.length > 0) {
      throw new Error("unrecognised content at end of stream");
    }
  };
});

// node_modules/pngjs/lib/filter-parse-sync.js
var require_filter_parse_sync = __commonJS((exports) => {
  var SyncReader = require_sync_reader();
  var Filter = require_filter_parse();
  exports.process = function(inBuffer, bitmapInfo) {
    let outBuffers = [];
    let reader = new SyncReader(inBuffer);
    let filter = new Filter(bitmapInfo, {
      read: reader.read.bind(reader),
      write: function(bufferPart) {
        outBuffers.push(bufferPart);
      },
      complete: function() {}
    });
    filter.start();
    reader.process();
    return Buffer.concat(outBuffers);
  };
});

// node_modules/pngjs/lib/parser-sync.js
var require_parser_sync = __commonJS((exports, module) => {
  var hasSyncZlib = true;
  var zlib = __require("zlib");
  var inflateSync = require_sync_inflate();
  if (!zlib.deflateSync) {
    hasSyncZlib = false;
  }
  var SyncReader = require_sync_reader();
  var FilterSync = require_filter_parse_sync();
  var Parser = require_parser();
  var bitmapper = require_bitmapper();
  var formatNormaliser = require_format_normaliser();
  module.exports = function(buffer, options) {
    if (!hasSyncZlib) {
      throw new Error("To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0");
    }
    let err;
    function handleError(_err_) {
      err = _err_;
    }
    let metaData;
    function handleMetaData(_metaData_) {
      metaData = _metaData_;
    }
    function handleTransColor(transColor) {
      metaData.transColor = transColor;
    }
    function handlePalette(palette) {
      metaData.palette = palette;
    }
    function handleSimpleTransparency() {
      metaData.alpha = true;
    }
    let gamma;
    function handleGamma(_gamma_) {
      gamma = _gamma_;
    }
    let inflateDataList = [];
    function handleInflateData(inflatedData2) {
      inflateDataList.push(inflatedData2);
    }
    let reader = new SyncReader(buffer);
    let parser = new Parser(options, {
      read: reader.read.bind(reader),
      error: handleError,
      metadata: handleMetaData,
      gamma: handleGamma,
      palette: handlePalette,
      transColor: handleTransColor,
      inflateData: handleInflateData,
      simpleTransparency: handleSimpleTransparency
    });
    parser.start();
    reader.process();
    if (err) {
      throw err;
    }
    let inflateData = Buffer.concat(inflateDataList);
    inflateDataList.length = 0;
    let inflatedData;
    if (metaData.interlace) {
      inflatedData = zlib.inflateSync(inflateData);
    } else {
      let rowSize = (metaData.width * metaData.bpp * metaData.depth + 7 >> 3) + 1;
      let imageSize = rowSize * metaData.height;
      inflatedData = inflateSync(inflateData, {
        chunkSize: imageSize,
        maxLength: imageSize
      });
    }
    inflateData = null;
    if (!inflatedData || !inflatedData.length) {
      throw new Error("bad png - invalid inflate data response");
    }
    let unfilteredData = FilterSync.process(inflatedData, metaData);
    inflateData = null;
    let bitmapData = bitmapper.dataToBitMap(unfilteredData, metaData);
    unfilteredData = null;
    let normalisedBitmapData = formatNormaliser(bitmapData, metaData, options.skipRescale);
    metaData.data = normalisedBitmapData;
    metaData.gamma = gamma || 0;
    return metaData;
  };
});

// node_modules/pngjs/lib/packer-sync.js
var require_packer_sync = __commonJS((exports, module) => {
  var hasSyncZlib = true;
  var zlib = __require("zlib");
  if (!zlib.deflateSync) {
    hasSyncZlib = false;
  }
  var constants = require_constants();
  var Packer = require_packer();
  module.exports = function(metaData, opt) {
    if (!hasSyncZlib) {
      throw new Error("To use the sync capability of this library in old node versions, please pin pngjs to v2.3.0");
    }
    let options = opt || {};
    let packer = new Packer(options);
    let chunks = [];
    chunks.push(Buffer.from(constants.PNG_SIGNATURE));
    chunks.push(packer.packIHDR(metaData.width, metaData.height));
    if (metaData.gamma) {
      chunks.push(packer.packGAMA(metaData.gamma));
    }
    let filteredData = packer.filterData(metaData.data, metaData.width, metaData.height);
    let compressedData = zlib.deflateSync(filteredData, packer.getDeflateOptions());
    filteredData = null;
    if (!compressedData || !compressedData.length) {
      throw new Error("bad png - invalid compressed data response");
    }
    chunks.push(packer.packIDAT(compressedData));
    chunks.push(packer.packIEND());
    return Buffer.concat(chunks);
  };
});

// node_modules/pngjs/lib/png-sync.js
var require_png_sync = __commonJS((exports) => {
  var parse2 = require_parser_sync();
  var pack = require_packer_sync();
  exports.read = function(buffer, options) {
    return parse2(buffer, options || {});
  };
  exports.write = function(png, options) {
    return pack(png, options);
  };
});

// node_modules/pngjs/lib/png.js
var require_png = __commonJS((exports) => {
  var util = __require("util");
  var Stream = __require("stream");
  var Parser = require_parser_async();
  var Packer = require_packer_async();
  var PNGSync = require_png_sync();
  var PNG = exports.PNG = function(options) {
    Stream.call(this);
    options = options || {};
    this.width = options.width | 0;
    this.height = options.height | 0;
    this.data = this.width > 0 && this.height > 0 ? Buffer.alloc(4 * this.width * this.height) : null;
    if (options.fill && this.data) {
      this.data.fill(0);
    }
    this.gamma = 0;
    this.readable = this.writable = true;
    this._parser = new Parser(options);
    this._parser.on("error", this.emit.bind(this, "error"));
    this._parser.on("close", this._handleClose.bind(this));
    this._parser.on("metadata", this._metadata.bind(this));
    this._parser.on("gamma", this._gamma.bind(this));
    this._parser.on("parsed", function(data) {
      this.data = data;
      this.emit("parsed", data);
    }.bind(this));
    this._packer = new Packer(options);
    this._packer.on("data", this.emit.bind(this, "data"));
    this._packer.on("end", this.emit.bind(this, "end"));
    this._parser.on("close", this._handleClose.bind(this));
    this._packer.on("error", this.emit.bind(this, "error"));
  };
  util.inherits(PNG, Stream);
  PNG.sync = PNGSync;
  PNG.prototype.pack = function() {
    if (!this.data || !this.data.length) {
      this.emit("error", "No data provided");
      return this;
    }
    process.nextTick(function() {
      this._packer.pack(this.data, this.width, this.height, this.gamma);
    }.bind(this));
    return this;
  };
  PNG.prototype.parse = function(data, callback) {
    if (callback) {
      let onParsed, onError;
      onParsed = function(parsedData) {
        this.removeListener("error", onError);
        this.data = parsedData;
        callback(null, this);
      }.bind(this);
      onError = function(err) {
        this.removeListener("parsed", onParsed);
        callback(err, null);
      }.bind(this);
      this.once("parsed", onParsed);
      this.once("error", onError);
    }
    this.end(data);
    return this;
  };
  PNG.prototype.write = function(data) {
    this._parser.write(data);
    return true;
  };
  PNG.prototype.end = function(data) {
    this._parser.end(data);
  };
  PNG.prototype._metadata = function(metadata) {
    this.width = metadata.width;
    this.height = metadata.height;
    this.emit("metadata", metadata);
  };
  PNG.prototype._gamma = function(gamma) {
    this.gamma = gamma;
  };
  PNG.prototype._handleClose = function() {
    if (!this._parser.writable && !this._packer.readable) {
      this.emit("close");
    }
  };
  PNG.bitblt = function(src, dst, srcX, srcY, width, height, deltaX, deltaY) {
    srcX |= 0;
    srcY |= 0;
    width |= 0;
    height |= 0;
    deltaX |= 0;
    deltaY |= 0;
    if (srcX > src.width || srcY > src.height || srcX + width > src.width || srcY + height > src.height) {
      throw new Error("bitblt reading outside image");
    }
    if (deltaX > dst.width || deltaY > dst.height || deltaX + width > dst.width || deltaY + height > dst.height) {
      throw new Error("bitblt writing outside image");
    }
    for (let y = 0;y < height; y++) {
      src.data.copy(dst.data, (deltaY + y) * dst.width + deltaX << 2, (srcY + y) * src.width + srcX << 2, (srcY + y) * src.width + srcX + width << 2);
    }
  };
  PNG.prototype.bitblt = function(dst, srcX, srcY, width, height, deltaX, deltaY) {
    PNG.bitblt(this, dst, srcX, srcY, width, height, deltaX, deltaY);
    return this;
  };
  PNG.adjustGamma = function(src) {
    if (src.gamma) {
      for (let y = 0;y < src.height; y++) {
        for (let x = 0;x < src.width; x++) {
          let idx = src.width * y + x << 2;
          for (let i = 0;i < 3; i++) {
            let sample = src.data[idx + i] / 255;
            sample = Math.pow(sample, 1 / 2.2 / src.gamma);
            src.data[idx + i] = Math.round(sample * 255);
          }
        }
      }
      src.gamma = 0;
    }
  };
  PNG.prototype.adjustGamma = function() {
    PNG.adjustGamma(this);
  };
});

// node_modules/pixelmatch/index.js
var require_pixelmatch = __commonJS((exports, module) => {
  module.exports = pixelmatch;
  var defaultOptions = {
    threshold: 0.1,
    includeAA: false,
    alpha: 0.1,
    aaColor: [255, 255, 0],
    diffColor: [255, 0, 0],
    diffColorAlt: null,
    diffMask: false
  };
  function pixelmatch(img1, img2, output, width, height, options) {
    if (!isPixelData(img1) || !isPixelData(img2) || output && !isPixelData(output))
      throw new Error("Image data: Uint8Array, Uint8ClampedArray or Buffer expected.");
    if (img1.length !== img2.length || output && output.length !== img1.length)
      throw new Error("Image sizes do not match.");
    if (img1.length !== width * height * 4)
      throw new Error("Image data size does not match width/height.");
    options = Object.assign({}, defaultOptions, options);
    const len = width * height;
    const a32 = new Uint32Array(img1.buffer, img1.byteOffset, len);
    const b32 = new Uint32Array(img2.buffer, img2.byteOffset, len);
    let identical = true;
    for (let i = 0;i < len; i++) {
      if (a32[i] !== b32[i]) {
        identical = false;
        break;
      }
    }
    if (identical) {
      if (output && !options.diffMask) {
        for (let i = 0;i < len; i++)
          drawGrayPixel(img1, 4 * i, options.alpha, output);
      }
      return 0;
    }
    const maxDelta = 35215 * options.threshold * options.threshold;
    let diff = 0;
    for (let y = 0;y < height; y++) {
      for (let x = 0;x < width; x++) {
        const pos = (y * width + x) * 4;
        const delta = colorDelta(img1, img2, pos, pos);
        if (Math.abs(delta) > maxDelta) {
          if (!options.includeAA && (antialiased(img1, x, y, width, height, img2) || antialiased(img2, x, y, width, height, img1))) {
            if (output && !options.diffMask)
              drawPixel(output, pos, ...options.aaColor);
          } else {
            if (output) {
              drawPixel(output, pos, ...delta < 0 && options.diffColorAlt || options.diffColor);
            }
            diff++;
          }
        } else if (output) {
          if (!options.diffMask)
            drawGrayPixel(img1, pos, options.alpha, output);
        }
      }
    }
    return diff;
  }
  function isPixelData(arr) {
    return ArrayBuffer.isView(arr) && arr.constructor.BYTES_PER_ELEMENT === 1;
  }
  function antialiased(img, x1, y1, width, height, img2) {
    const x0 = Math.max(x1 - 1, 0);
    const y0 = Math.max(y1 - 1, 0);
    const x2 = Math.min(x1 + 1, width - 1);
    const y2 = Math.min(y1 + 1, height - 1);
    const pos = (y1 * width + x1) * 4;
    let zeroes = x1 === x0 || x1 === x2 || y1 === y0 || y1 === y2 ? 1 : 0;
    let min = 0;
    let max = 0;
    let minX, minY, maxX, maxY;
    for (let x = x0;x <= x2; x++) {
      for (let y = y0;y <= y2; y++) {
        if (x === x1 && y === y1)
          continue;
        const delta = colorDelta(img, img, pos, (y * width + x) * 4, true);
        if (delta === 0) {
          zeroes++;
          if (zeroes > 2)
            return false;
        } else if (delta < min) {
          min = delta;
          minX = x;
          minY = y;
        } else if (delta > max) {
          max = delta;
          maxX = x;
          maxY = y;
        }
      }
    }
    if (min === 0 || max === 0)
      return false;
    return hasManySiblings(img, minX, minY, width, height) && hasManySiblings(img2, minX, minY, width, height) || hasManySiblings(img, maxX, maxY, width, height) && hasManySiblings(img2, maxX, maxY, width, height);
  }
  function hasManySiblings(img, x1, y1, width, height) {
    const x0 = Math.max(x1 - 1, 0);
    const y0 = Math.max(y1 - 1, 0);
    const x2 = Math.min(x1 + 1, width - 1);
    const y2 = Math.min(y1 + 1, height - 1);
    const pos = (y1 * width + x1) * 4;
    let zeroes = x1 === x0 || x1 === x2 || y1 === y0 || y1 === y2 ? 1 : 0;
    for (let x = x0;x <= x2; x++) {
      for (let y = y0;y <= y2; y++) {
        if (x === x1 && y === y1)
          continue;
        const pos2 = (y * width + x) * 4;
        if (img[pos] === img[pos2] && img[pos + 1] === img[pos2 + 1] && img[pos + 2] === img[pos2 + 2] && img[pos + 3] === img[pos2 + 3])
          zeroes++;
        if (zeroes > 2)
          return true;
      }
    }
    return false;
  }
  function colorDelta(img1, img2, k, m, yOnly) {
    let r1 = img1[k + 0];
    let g1 = img1[k + 1];
    let b1 = img1[k + 2];
    let a1 = img1[k + 3];
    let r2 = img2[m + 0];
    let g2 = img2[m + 1];
    let b2 = img2[m + 2];
    let a2 = img2[m + 3];
    if (a1 === a2 && r1 === r2 && g1 === g2 && b1 === b2)
      return 0;
    if (a1 < 255) {
      a1 /= 255;
      r1 = blend(r1, a1);
      g1 = blend(g1, a1);
      b1 = blend(b1, a1);
    }
    if (a2 < 255) {
      a2 /= 255;
      r2 = blend(r2, a2);
      g2 = blend(g2, a2);
      b2 = blend(b2, a2);
    }
    const y1 = rgb2y(r1, g1, b1);
    const y2 = rgb2y(r2, g2, b2);
    const y = y1 - y2;
    if (yOnly)
      return y;
    const i = rgb2i(r1, g1, b1) - rgb2i(r2, g2, b2);
    const q = rgb2q(r1, g1, b1) - rgb2q(r2, g2, b2);
    const delta = 0.5053 * y * y + 0.299 * i * i + 0.1957 * q * q;
    return y1 > y2 ? -delta : delta;
  }
  function rgb2y(r, g, b) {
    return r * 0.29889531 + g * 0.58662247 + b * 0.11448223;
  }
  function rgb2i(r, g, b) {
    return r * 0.59597799 - g * 0.2741761 - b * 0.32180189;
  }
  function rgb2q(r, g, b) {
    return r * 0.21147017 - g * 0.52261711 + b * 0.31114694;
  }
  function blend(c, a) {
    return 255 + (c - 255) * a;
  }
  function drawPixel(output, pos, r, g, b) {
    output[pos + 0] = r;
    output[pos + 1] = g;
    output[pos + 2] = b;
    output[pos + 3] = 255;
  }
  function drawGrayPixel(img, i, alpha, output) {
    const r = img[i + 0];
    const g = img[i + 1];
    const b = img[i + 2];
    const val = blend(rgb2y(r, g, b), alpha * img[i + 3] / 255);
    drawPixel(output, i, val, val, val);
  }
});

// src/core/index.ts
var init_core = __esm(() => {
  init_schemas();
  init_io();
  init_validate();
  init_combos();
  init_tpl();
  init_tokens();
  init_css();
  init_render();
  init_pattern();
  init_preview();
  init_renderCheck();
  init_frameCheck();
});

// src/migrate/compare.ts
var exports_compare = {};
__export(exports_compare, {
  compareV6: () => compareV6
});
import { mkdirSync as mkdirSync9, readFileSync as readFileSync15, writeFileSync as writeFileSync9 } from "node:fs";
import path19 from "node:path";
async function compareV6(LEGACY, SOURCE, BASELINE, REPORT) {
  const src = loadSource(SOURCE);
  const baseline = JSON.parse(readFileSync15(BASELINE, "utf8"));
  const v6Css = readFileSync15(path19.join(LEGACY, "data/token.css"), "utf8") + readFileSync15(path19.join(LEGACY, "data/preview.css"), "utf8");
  const base = tokensCss(src.tokens, src.system?.themes) + rulesCss(src.styles?.rules ?? []) + keyframesCss(src.styles?.keyframes);
  mkdirSync9(path19.join(REPORT, "diff"), { recursive: true });
  const browser = await openBrowser();
  if (!browser)
    return;
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 });
  const shot = async (css, html) => {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div id="stage" style="display:inline-block;padding:16px">${html}</div></body></html>`);
    await page.evaluate(() => document.fonts.ready);
    return import_pngjs.PNG.sync.read(await page.locator("#stage").screenshot({ animations: "disabled" }));
  };
  const results = [];
  for (const { data: c } of src.components) {
    const css = base + rulesCss(c.styles.rules);
    for (const b of baseline[c.id] ?? []) {
      const a = await shot(v6Css, b.v6);
      const m = await shot(css, renderCombo(c, b.when).html);
      if (a.width !== m.width || a.height !== m.height) {
        results.push({ id: c.id, key: b.key, status: `size ${a.width}x${a.height}→${m.width}x${m.height}` });
        continue;
      }
      const out = new import_pngjs.PNG({ width: a.width, height: a.height });
      const diff = import_pixelmatch.default(a.data, m.data, out.data, a.width, a.height, { threshold: 0 });
      if (diff)
        writeFileSync9(path19.join(REPORT, "diff", `${c.id}__${b.key.replace(/[&=]/g, "_")}.png`), import_pngjs.PNG.sync.write(out));
      results.push({ id: c.id, key: b.key, status: diff ? "pixels" : "same", ...diff ? { diff } : {} });
    }
  }
  await browser.close();
  writeFileSync9(path19.join(REPORT, "compare.json"), JSON.stringify(results, null, 1));
  const bad = results.filter((r) => r.status !== "same");
  return { components: src.components.length, combos: results.length, same: results.length - bad.length, bad };
}
var import_pngjs, import_pixelmatch;
var init_compare = __esm(() => {
  init_core();
  import_pngjs = __toESM(require_png(), 1);
  import_pixelmatch = __toESM(require_pixelmatch(), 1);
});

// src/migrate/storybook.ts
var exports_storybook = {};
__export(exports_storybook, {
  migrateStorybook: () => migrateStorybook2,
  isStorybookWorkDir: () => isStorybookWorkDir2
});
import { createHash as createHash6 } from "node:crypto";
import { copyFileSync as copyFileSync3, existsSync as existsSync15, mkdirSync as mkdirSync10, readdirSync as readdirSync13, readFileSync as readFileSync16, writeFileSync as writeFileSync10 } from "node:fs";
import path20 from "node:path";
function isStorybookWorkDir2(LEGACY) {
  const css = path20.join(LEGACY, "data/preview.css");
  if (!existsSync15(css))
    return false;
  const head = readFileSync16(css, "utf8").slice(0, 400);
  const agent = existsSync15(path20.join(LEGACY, "_trace/agent.json")) ? JSON.parse(readFileSync16(path20.join(LEGACY, "_trace/agent.json"), "utf8")) : {};
  return agent.styleMode === "tailwind" || /tailwindcss/i.test(head);
}
function hostContent2(html, hostClass = "pv-host") {
  const body2 = html.slice(Math.max(0, html.search(/<body[\s>]/)));
  const find = (nodes2) => {
    for (const n of nodes2) {
      if (!isEl(n))
        continue;
      if ((n.attrs.find((a) => a[0] === "class")?.[1] ?? "").split(/\s+/).includes(hostClass))
        return n;
      const hit = find(n.children);
      if (hit)
        return hit;
    }
  };
  const host = find(parseHtml(body2.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "")));
  if (!host)
    throw new Error(`预览里没有 .${hostClass}`);
  const clean = (n) => {
    if (!isEl(n))
      return n;
    const attrs = n.attrs.filter(([k]) => !k.startsWith("data-pv-")).map(([k, v]) => k === "class" && v !== null ? [k, v.split(/\s+/).filter((c) => c && !c.startsWith("pv-")).join(" ")] : [k, v]).map(([k, v]) => k === "style" && v ? [k, fixStyle2(v)] : [k, v]).filter(([k, v]) => !((k === "class" || k === "style") && v === ""));
    const out = { ...n, attrs, children: n.children.map(clean) };
    if (n.tag === "svg" && /\s(?:fill|stroke|stop-color)="(?:#|rgba?\()/i.test(serializeHtml([out])) && !out.attrs.some(([k]) => k === "data-ds-source"))
      out.attrs = [...out.attrs, ["data-ds-source", null]];
    return out;
  };
  const nodes = host.children.map(clean).filter((n) => !("text" in n) || n.text.trim());
  const elements = nodes.filter(isEl);
  if (elements.length === 1 && nodes.length === 1)
    return nodes;
  return [{ tag: "div", attrs: [["style", "display:contents"]], self: false, children: nodes }];
}
function migrateStorybook2(LEGACY, OUT) {
  const read = (p) => JSON.parse(readFileSync16(path20.join(LEGACY, p), "utf8"));
  const agent = existsSync15(path20.join(LEGACY, "_trace/agent.json")) ? read("_trace/agent.json") : {};
  const cssFile = (agent.cssFile ?? "vendor.css").replace(/[^\w.-]/g, "") || "vendor.css";
  mkdirSync10(path20.join(OUT, "assets"), { recursive: true });
  copyFileSync3(path20.join(LEGACY, "data/preview.css"), path20.join(OUT, "assets", cssFile));
  const sysFile = path20.join(OUT, "system.json");
  const sys = JSON.parse(readFileSync16(sysFile, "utf8"));
  sys.styleMode = "vendored";
  sys.assets = { ...sys.assets ?? {}, vendoredCss: [cssFile] };
  writeFileSync10(sysFile, JSON.stringify(sys, null, 2) + `
`);
  const tokenDoc = JSON.parse(readFileSync16(path20.join(OUT, "tokens.json"), "utf8"));
  const vendored = readFileSync16(path20.join(OUT, "assets", cssFile), "utf8");
  knownVars2 = new Set([
    ...Object.entries(tokenDoc.tokens).flatMap(([n, t]) => typeof t.$value === "object" && t.$value ? [n, ...Object.keys(t.$value).map((k) => `${n}-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`)] : [n]),
    ...[...vendored.matchAll(/(?:^|[{;\s])--([\w-]+)\s*:/g)].map((m) => m[1])
  ]);
  droppedVars2.clear();
  const ix = read("data/components/index.json");
  const categories = new Map;
  const report2 = [];
  const written = [];
  for (const item of ix.items) {
    const dir = path20.dirname(item);
    const spec = read(`data/components/${item}`);
    const pv = read(`data/components/${dir}/preview.json`);
    const id = kebab3(spec.name);
    const variants = pv.variants ?? [];
    const st = pv.states && "options" in pv.states ? pv.states : undefined;
    const stateKey = st?.key ?? (variants.some((v) => v.key === "state") ? "status" : "state");
    const props = variants.map((v) => ({
      key: v.key,
      label: v.label,
      values: v.options.map((o) => ({ value: slug2(o.value), label: String(o.label) })),
      default: slug2(pv.default[v.key] ?? v.options[0].value)
    }));
    const states = st ? { key: st.key, label: st.label, default: slug2(pv.default[st.key] ?? st.options[0].value), values: st.options.map((o) => ({ value: slug2(o.value), label: String(o.label) })) } : { key: stateKey, label: "状态", default: "default", values: [{ value: "default", label: "默认" }] };
    const toWhen = (key) => {
      const w = {};
      for (const kv of key.split("&").filter(Boolean)) {
        const [k, v] = kv.split("=");
        w[k] = slug2(v);
      }
      if (!st)
        w[stateKey] = "default";
      return w;
    };
    const rows = Object.entries(pv.combos).map(([key, file2]) => ({ when: toWhen(key), nodes: hostContent2(readFileSync16(path20.join(LEGACY, "data/components", dir, file2), "utf8")) }));
    const { template, values } = inferTemplate(rows.map((r) => r.nodes), id);
    const axes = [...props.map((p) => p.key), states.key];
    const f = factor(rows.map((r, i) => ({ when: r.when, v: values[i] })), axes);
    const all = axes.reduce((acc, k) => acc.flatMap((w) => (k === states.key ? states.values : props.find((p) => p.key === k).values).map((v) => ({ ...w, [k]: v.value }))), [{}]);
    const have = new Set(rows.map((r) => JSON.stringify(axes.map((k) => r.when[k]))));
    const whyOf = (w) => {
      const hit = Object.entries(pv.omitted ?? {}).find(([k]) => JSON.stringify(axes.map((a) => toWhen(k)[a])) === JSON.stringify(axes.map((a) => w[a])));
      return hit?.[1].why ?? "源规范的预览没有画这个组合";
    };
    const exclude = all.filter((w) => !have.has(JSON.stringify(axes.map((k) => w[k])))).map((w) => ({ when: w, why: whyOf(w) }));
    const summary = text2(spec.summary) || `${spec.title} ${spec.name}`;
    const c = {
      $schema: "octo-component/1",
      uid: uid2(id),
      id,
      name: spec.title,
      enName: spec.name,
      category: spec.group,
      status: "stable",
      props,
      states,
      template,
      ...Object.keys(f.data).length ? { data: f.data } : {},
      propData: Object.fromEntries(props.map((p) => [p.key, Object.fromEntries(p.values.map((v) => [v.value, f.axisData[p.key]?.[v.value] ?? {}]))])),
      stateData: Object.fromEntries(states.values.map((v) => [v.value, f.axisData[states.key]?.[v.value] ?? {}])),
      ...f.overrides.length ? { overrides: f.overrides.map((o) => ({ when: o.when, data: o.data, why: "沿用源组件库的预览：这个组合和按维度推出的值不同" })) } : {},
      ...exclude.length ? { exclude } : {},
      styles: { mode: "vendored", rules: [] },
      preview: { width: 1440 },
      docs: { summary, use: (spec.use ?? []).map(text2).filter(Boolean), ...spec.dont?.length ? { dont: spec.dont.map(text2).filter(Boolean) } : {} },
      meta: { importedFrom: `data/components/${dir}`, styleMode: "tailwind" }
    };
    const mismatch = rows.filter((r) => {
      try {
        return canonical(parseHtml(renderCombo(c, r.when, { attrs: false }).html)) !== canonical(r.nodes);
      } catch {
        return true;
      }
    }).map((r) => Object.values(r.when).join("/"));
    const file = `components/${spec.group}/${id}/component.json`;
    written.push({ file, c });
    categories.set(spec.group, [...categories.get(spec.group) ?? [], id]);
    report2.push({ component: id, combos: rows.length, excluded: exclude.length, templateChars: template.length, waived: [], errors: mismatch.length ? [`RENDER_MISMATCH ${mismatch.length} 个组合渲染结果和源预览不同：${mismatch.slice(0, 3).join("、")}`] : [] });
  }
  const write = (rel, data) => {
    mkdirSync10(path20.dirname(path20.join(OUT, rel)), { recursive: true });
    writeFileSync10(path20.join(OUT, rel), JSON.stringify(data, null, 2) + `
`);
  };
  const index = { $schema: "octo-index/1", categories: ix.groups.filter((g) => categories.has(g)).map((g, i) => ({ id: g, label: g, order: i + 1, items: categories.get(g) })) };
  write("components/index.json", index);
  for (const w of written)
    write(w.file, w.c);
  const src = loadSource(OUT);
  const ctx = contextOf(src);
  for (const w of written) {
    const r = validateComponent(w.c, w.file, ctx);
    const codes = [...new Set(r.errors.map((e) => e.code))];
    const waive = codes.filter((code) => WAIVE2[code]);
    if (waive.length) {
      w.c.waivers = waive.map((code) => ({ code, why: WAIVE2[code] }));
      write(w.file, w.c);
    }
    const row = report2.find((x) => x.component === w.c.id);
    row.waived = waive;
    row.errors = [...row.errors, ...r.errors.filter((e) => !WAIVE2[e.code]).map((e) => `${e.code} ${e.message}`)];
  }
  const patterns = [];
  if (existsSync15(path20.join(LEGACY, "data/patterns/index.json"))) {
    const pix = read("data/patterns/index.json");
    const cats = new Map;
    for (const item of pix.items) {
      const dir = path20.dirname(item);
      const spec = read(`data/patterns/${item}`);
      const page = readdirSync13(path20.join(LEGACY, "data/patterns", dir)).find((f) => f.endsWith(".html"));
      if (!page)
        continue;
      const raw2 = readFileSync16(path20.join(LEGACY, "data/patterns", dir, page), "utf8");
      const width = Number(/data-w="(\d+)"/.exec(raw2)?.[1] ?? 1440);
      const html = serializeHtml(hostContent2(raw2, "pv-story"));
      const id = kebab3(spec.name);
      const pt = {
        $schema: "octo-pattern/1",
        uid: `pt_${createHash6("sha256").update(`pattern:${id}`).digest("hex").slice(0, 12)}`,
        id,
        name: spec.title,
        category: spec.group,
        status: "stable",
        layout: { region: "page", tag: "div", children: [{ html }] },
        contentArea: "page",
        docs: {
          summary: text2(spec.summary) || `${spec.title} ${spec.name}`,
          ...spec.use?.length ? { useWhen: spec.use.map(text2).filter(Boolean) } : {},
          ...spec.parts?.length ? { structure: spec.parts.map((x) => `${x.part ? `${x.part}：` : ""}${text2(x)}`).filter(Boolean) } : {}
        },
        preview: { width },
        meta: { importedFrom: `data/patterns/${dir}`, styleMode: "tailwind" }
      };
      write(`patterns/${spec.group}/${id}/pattern.json`, pt);
      cats.set(spec.group, [...cats.get(spec.group) ?? [], id]);
      patterns.push({ pattern: id, chars: html.length });
    }
    write("patterns/index.json", { $schema: "octo-index/1", categories: pix.groups.filter((g) => cats.has(g)).map((g, i) => ({ id: g, label: g, order: i + 1, items: cats.get(g) })) });
  }
  knownVars2 = undefined;
  const exceptions = [...droppedVars2].map(([v, n]) => ({ kind: "undefined-variable", detail: `源预览里 ${n} 处用了不存在的变量 --${v}，浏览器本就忽略这些声明；迁移时删去，显示不变` }));
  return { styleMode: "vendored", cssFile, components: report2, patterns, exceptions };
}
var slug2 = (v) => String(v).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "v", kebab3 = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase(), text2 = (x) => (typeof x === "string" ? x : x?.t ?? "").trim(), uid2 = (id) => `cp_${createHash6("sha256").update(`component:${id}`).digest("hex").slice(0, 12)}`, knownVars2, droppedVars2, fixStyle2 = (style) => {
  if (!knownVars2)
    return style;
  return style.split(";").filter((d) => {
    const bad = [...d.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]).filter((v) => !v.startsWith("tw-") && !knownVars2.has(v));
    for (const v of bad)
      droppedVars2.set(v, (droppedVars2.get(v) ?? 0) + 1);
    return !bad.length;
  }).join(";").trim();
}, WAIVE2;
var init_storybook = __esm(() => {
  init_io();
  init_validate();
  init_unify();
  init_render();
  droppedVars2 = new Map;
  WAIVE2 = {
    PARADIGM_LITERAL_COLOR: "源组件库渲染出的行内颜色，原样保留（Tailwind 模式）",
    PARADIGM_CLASS_UNDEFINED: "源组件库的标记类（如 group、peer）或运行时类，本身没有样式",
    PARADIGM_STATES: "源规范的预览没有画这些状态，迁移不补造",
    PARADIGM_DOCS: "源规范没有写用途 / 使用规则（转化报告已记录），待设计补充"
  };
});

// src/migrate/compareStorybook.ts
var exports_compareStorybook = {};
__export(exports_compareStorybook, {
  compareStorybook: () => compareStorybook
});
import { mkdirSync as mkdirSync11, readFileSync as readFileSync17, writeFileSync as writeFileSync11 } from "node:fs";
import path21 from "node:path";
function v6Combo(file) {
  const html = readFileSync17(file, "utf8");
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join(`
`);
  const find = (nodes) => {
    for (const n of nodes) {
      if (!isEl(n))
        continue;
      if ((n.attrs.find((a) => a[0] === "class")?.[1] ?? "").split(/\s+/).includes("pv-host"))
        return n.children;
      const hit = find(n.children);
      if (hit)
        return hit;
    }
  };
  const strip = (n) => isEl(n) ? { ...n, attrs: n.attrs.filter(([k]) => !k.startsWith("data-pv-")).map(([k, v]) => [k, k === "class" && v ? v.split(/\s+/).filter((c) => !c.startsWith("pv-")).join(" ") : v]), children: n.children.map(strip) } : n;
  const body2 = html.slice(Math.max(0, html.search(/<body[\s>]/))).replace(/<script[\s\S]*?<\/script>/g, "");
  return { css, markup: serializeHtml((find(parseHtml(body2)) ?? []).map(strip)) };
}
async function compareStorybook(LEGACY, SOURCE, REPORT) {
  const src = loadSource(SOURCE);
  const base = tokensCss(src.tokens, src.system?.themes) + src.vendoredCss + rulesCss(src.styles?.rules ?? []) + keyframesCss(src.styles?.keyframes);
  mkdirSync11(path21.join(REPORT, "diff"), { recursive: true });
  const browser = await openBrowser();
  if (!browser)
    return;
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 });
  const shot = async (css, html) => {
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body style="margin:0"><div id="stage" style="display:inline-block;padding:16px">${html}</div></body></html>`);
    await page.evaluate(() => document.fonts.ready);
    return import_pngjs2.PNG.sync.read(await page.locator("#stage").screenshot({ animations: "disabled" }));
  };
  const ix = JSON.parse(readFileSync17(path21.join(LEGACY, "data/components/index.json"), "utf8"));
  const results = [];
  for (const item of ix.items) {
    const dir = path21.dirname(item);
    const pv = JSON.parse(readFileSync17(path21.join(LEGACY, "data/components", dir, "preview.json"), "utf8"));
    const spec = JSON.parse(readFileSync17(path21.join(LEGACY, "data/components", item), "utf8"));
    const c = src.components.find((x) => x.data.enName === spec.name)?.data;
    if (!c) {
      results.push({ id: spec.name, key: "*", status: "missing" });
      continue;
    }
    for (const [key, file] of Object.entries(pv.combos)) {
      const when = Object.fromEntries(key.split("&").filter(Boolean).map((kv) => {
        const [k, v] = kv.split("=");
        return [k, slug3(v)];
      }));
      const v6 = v6Combo(path21.join(LEGACY, "data/components", dir, file));
      const a = await shot(v6.css, v6.markup);
      const m = await shot(base, renderCombo(c, when, { attrs: false }).html);
      if (a.width !== m.width || a.height !== m.height) {
        results.push({ id: c.id, key, status: `size ${a.width}x${a.height}→${m.width}x${m.height}` });
        continue;
      }
      const out = new import_pngjs2.PNG({ width: a.width, height: a.height });
      const diff = import_pixelmatch2.default(a.data, m.data, out.data, a.width, a.height, { threshold: 0 });
      if (diff)
        writeFileSync11(path21.join(REPORT, "diff", `${c.id}__${key.replace(/[&=]/g, "_") || "default"}.png`), import_pngjs2.PNG.sync.write(out));
      results.push({ id: c.id, key: key || "default", status: diff ? "pixels" : "same", ...diff ? { diff } : {} });
    }
  }
  await browser.close();
  writeFileSync11(path21.join(REPORT, "compare.json"), JSON.stringify(results, null, 1));
  const bad = results.filter((r) => r.status !== "same");
  return { components: src.components.length, combos: results.length, same: results.length - bad.length, bad };
}
var import_pngjs2, import_pixelmatch2, slug3 = (v) => String(v).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "v";
var init_compareStorybook = __esm(() => {
  init_core();
  init_unify();
  import_pngjs2 = __toESM(require_png(), 1);
  import_pixelmatch2 = __toESM(require_pixelmatch(), 1);
});

// src/core/index.ts
init_schemas();
init_io();
init_validate();
init_combos();
init_tpl();
init_tokens();
init_css();
init_render();
init_pattern();
init_preview();
init_renderCheck();
init_frameCheck();

// src/build/index.ts
init_build();
init_write();

// src/store/index.ts
init_store();

// src/store/service.ts
init_fsx();
init_store();
import { randomBytes as randomBytes3 } from "node:crypto";
import { mkdtempSync as mkdtempSync3, rmSync as rmSync5, writeFileSync as writeFileSync4 } from "node:fs";
import os4 from "node:os";
import { readFileSync as readFileSync8 } from "node:fs";
import { createServer } from "node:http";
import path11 from "node:path";
var KINDS = ["system", "tokens", "styles", "component", "pattern", "guide", "index"];
var TYPES = { ".json": "application/json; charset=utf-8", ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
var errorBody = (code, message, detail) => ({ ok: false, errors: [{ code, level: "error", file: "", path: "", message }], warnings: [], ...detail !== undefined ? { detail } : {} });
async function body(req) {
  const chunks = [];
  for await (const c of req)
    chunks.push(c);
  if (!chunks.length)
    return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new DsError("SCHEMA_INVALID", "请求体不是合法 JSON");
  }
}
async function raw(req, limit) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limit)
      throw new DsError("SCHEMA_INVALID", `上传内容超过 ${Math.round(limit / 1024 / 1024)} MB`, 413);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
var sendJson = (res, status, data) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
};
var sendFile = (res, p) => {
  res.writeHead(200, { "content-type": TYPES[path11.extname(p)] ?? (/\.jpe?g$/.test(p) ? "image/jpeg" : /\.webp$/.test(p) ? "image/webp" : "application/octet-stream"), "cache-control": "no-store" });
  res.end(readFileSync8(p));
};
async function handleServiceRequest(store, req, res, pathname) {
  const send = sendJson, file = sendFile;
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const seg = (pathname ?? url.pathname).split("/").filter(Boolean).map(decodeURIComponent);
    const m = req.method ?? "GET";
    if (seg[0] !== "api")
      throw new DsError("NOT_FOUND", "没有这个接口", 404);
    if (m === "GET" && seg.length === 2 && seg[1] === "systems")
      return send(res, 200, { ok: true, systems: store.listSystems() });
    if (m === "GET" && seg[1] === "resolve") {
      const session = url.searchParams.get("session"), system = url.searchParams.get("system");
      if (!session || !system)
        throw new DsError("SCHEMA_INVALID", "需要 session 和 system");
      return send(res, 200, { ok: true, ...await store.resolve(session, system) });
    }
    if (m === "POST" && seg[1] === "bindings" && seg[2] === "upgrade") {
      const b = await body(req);
      return send(res, 200, { ok: true, ...await store.upgrade(String(b.session), String(b.system)) });
    }
    if (m === "POST" && seg[1] === "import") {
      const confirm = url.searchParams.get("confirm") === "1";
      const type = String(req.headers["content-type"] ?? "");
      if (type.includes("application/json")) {
        const b = await body(req);
        if (typeof b.path !== "string")
          throw new DsError("SCHEMA_INVALID", "需要 path（导入包文件夹或 zip 的路径）");
        return send(res, 200, await store.importPackage(b.path, { confirm: confirm || !!b.confirm }));
      }
      const chunks = [];
      for await (const c of req)
        chunks.push(c);
      const tmp = mkdtempSync3(path11.join(os4.tmpdir(), "dskit-upload-"));
      try {
        const zip = path11.join(tmp, "package.zip");
        writeFileSync4(zip, Buffer.concat(chunks));
        return send(res, 200, await store.importPackage(zip, { confirm }));
      } finally {
        rmSync5(tmp, { recursive: true, force: true });
      }
    }
    if (m === "POST" && seg[1] === "inspect" && seg.length === 2) {
      const type = String(req.headers["content-type"] ?? "");
      if (type.includes("application/json")) {
        const b = await body(req);
        if (typeof b.path !== "string")
          throw new DsError("SCHEMA_INVALID", "需要 path（导入包文件夹或 zip 的路径）");
        return send(res, 200, await store.inspectPackage(b.path));
      }
      const tmp = mkdtempSync3(path11.join(os4.tmpdir(), "dskit-upload-"));
      try {
        const zip = path11.join(tmp, "package.zip");
        writeFileSync4(zip, await raw(req, 200 * 1024 * 1024));
        return send(res, 200, await store.inspectPackage(zip));
      } finally {
        rmSync5(tmp, { recursive: true, force: true });
      }
    }
    if (m === "GET" && seg[1] === "inspect" && seg[3] === "site")
      return file(res, store.inspectFile(seg[2], seg.slice(4).join("/")));
    if (seg[1] !== "systems" || !seg[2])
      throw new DsError("NOT_FOUND", "没有这个接口", 404);
    const id = seg[2];
    if (m === "GET" && seg.length === 3)
      return send(res, 200, { ok: true, system: store.getSystem(id) });
    if (m === "GET" && seg[3] === "imports")
      return send(res, 200, { ok: true, imports: store.imports(id) });
    if (m === "PATCH" && seg[3] === "listing")
      return send(res, 200, await store.updateListing(id, await body(req)));
    if (m === "PUT" && seg[3] === "cover")
      return send(res, 200, await store.setCover(id, await raw(req, 2 * 1024 * 1024 + 1), String(req.headers["content-type"] ?? "")));
    if (m === "GET" && seg[3] === "cover")
      return file(res, store.coverFile(id));
    if (seg[3] === "source") {
      const kind = seg[4];
      if (!KINDS.includes(kind))
        throw new DsError("SCHEMA_INVALID", `kind 只能是 ${KINDS.join(" / ")}`);
      const key = seg.slice(5).join("/") || undefined;
      if (m === "GET")
        return send(res, 200, { ok: true, ...store.getSource(id, kind, key) });
      if (m === "PUT") {
        const b = await body(req);
        if (typeof b.expectedRevision !== "number")
          throw new DsError("REVISION_CONFLICT", "写来源必须带 expectedRevision", 409);
        const r = await store.putSource(id, kind, key, b.content, b.expectedRevision, b.summary);
        return send(res, r.written ? 200 : 422, r);
      }
    }
    if (m === "POST" && seg[3] === "validate") {
      const b = await body(req);
      const r = b.content !== undefined ? store.validate(id, { kind: b.kind, key: b.key, content: b.content }) : store.validate(id);
      return send(res, 200, r);
    }
    if (m === "POST" && seg[3] === "preview") {
      const b = await body(req);
      return send(res, 200, await store.preview(id, b.only));
    }
    if (m === "POST" && seg[3] === "publish") {
      const b = await body(req);
      return send(res, 200, await store.publish(id, { note: String(b.note ?? ""), version: b.version, allowUnchanged: !!b.allowUnchanged }));
    }
    if (m === "POST" && seg[3] === "rollback") {
      const b = await body(req);
      return send(res, 200, await store.rollback(id, String(b.releaseId)));
    }
    if (m === "GET" && seg[3] === "releases" && seg[5] === "site") {
      const f = store.siteFile(id, seg[4], seg.slice(6).join("/"));
      res.writeHead(200, { "content-type": TYPES[path11.extname(f.path)] ?? "application/octet-stream", "cache-control": f.immutable && seg[4] !== "current" ? "public, max-age=31536000, immutable" : "no-store" });
      res.end(readFileSync8(f.path));
      return;
    }
    throw new DsError("NOT_FOUND", "没有这个接口", 404);
  } catch (e) {
    if (e instanceof DsError)
      return send(res, e.status, errorBody(e.code, e.message, e.detail));
    console.error("[ds-service]", e);
    return send(res, 500, errorBody("INTERNAL", e.message));
  }
}
function startService(opts) {
  const store = new Store(opts.store, opts.role, opts.by, { render: opts.render });
  const token = opts.token ?? randomBytes3(16).toString("hex");
  const server = createServer(async (req, res) => {
    if (req.headers["x-ds-token"] !== token)
      return sendJson(res, 401, errorBody("UNAUTHORIZED", "缺少或错误的 x-ds-token"));
    return handleServiceRequest(store, req, res);
  });
  return new Promise((resolve2, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve2({ port, token, url: `http://127.0.0.1:${port}`, store, stop: () => new Promise((r) => server.close(() => r())) });
    });
  });
}

// src/store/index.ts
init_fsx();
init_permissions();
init_transaction();

// src/package/package.ts
init_io();
init_schemas();
init_validate();
init_write();
import { spawnSync as spawnSync3 } from "node:child_process";
import { cpSync as cpSync3, existsSync as existsSync9, mkdirSync as mkdirSync4, mkdtempSync as mkdtempSync4, readdirSync as readdirSync7, readFileSync as readFileSync10, rmSync as rmSync6, statSync as statSync5, writeFileSync as writeFileSync5 } from "node:fs";
import os5 from "node:os";
import path13 from "node:path";
var PACKAGE_FORMAT2 = "octo-dsimport/1";
var REPORT_FILE2 = "导入报告.md";
var REJECT_CODES2 = new Set(["SCHEMA_INVALID", "ID_DUPLICATE", "ID_FORMAT", "REF_TOKEN_MISSING", "REF_CYCLE", "REF_TYPE", "REF_COMPONENT_MISSING", "REF_PROP_VALUE", "INDEX_MISMATCH"]);
var contentHash2 = (sourceDir) => `sha256:${sourceHash(sourceDir).slice(7, 23)}`;
var itemsOf2 = (sourceDir, sub) => {
  const s = loadSource(sourceDir);
  return (sub === "components" ? s.components : s.patterns).map((x) => `${x.data.category}/${x.data.id}`).sort();
};
function needsFixOf2(sourceDir, errors) {
  const out = {};
  const uidOf = (file) => {
    if (!/^(components|patterns)\//.test(file))
      return file || "source";
    try {
      return JSON.parse(readFileSync10(path13.join(sourceDir, file), "utf8")).uid ?? file;
    } catch {
      return file;
    }
  };
  for (const e of errors)
    (out[uidOf(e.file)] ??= []).push(e);
  return out;
}
function writePackage(sourceDir, out, opts) {
  rmSync6(out, { recursive: true, force: true });
  mkdirSync4(out, { recursive: true });
  cpSync3(sourceDir, path13.join(out, "source"), { recursive: true });
  if (opts.trace && existsSync9(opts.trace))
    cpSync3(opts.trace, path13.join(out, "trace"), { recursive: true });
  const src = path13.join(out, "source");
  const sys = JSON.parse(readFileSync10(path13.join(src, "system.json"), "utf8"));
  const v = validateSource(src);
  const needsFix = needsFixOf2(src, v.errors);
  const manifest = {
    format: PACKAGE_FORMAT2,
    system: { id: sys.id, name: sys.name },
    converter: opts.converter,
    kit: KIT_VERSION,
    sourceSpec: opts.sourceSpec,
    createdAt: opts.createdAt ?? new Date().toISOString(),
    contentHash: contentHash2(src),
    components: itemsOf2(src, "components"),
    patterns: itemsOf2(src, "patterns"),
    selfCheck: { ok: v.ok, errors: v.errors.length, needsFix: Object.keys(needsFix) }
  };
  writeFileSync5(path13.join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + `
`);
  writeFileSync5(path13.join(out, REPORT_FILE2), reportOf(manifest, v, opts));
  return { manifest, result: v };
}
function reportOf(m, v, opts) {
  const r = opts.migrateReport;
  const byKind = (k) => (r?.exceptions ?? []).filter((e) => e.kind === k);
  const waived = v.warnings.filter((w) => w.message.includes("已豁免"));
  const others = v.warnings.filter((w) => !w.message.includes("已豁免"));
  const line = (i) => `- \`${i.file}\` ${i.code}：${i.message}`;
  return [
    "# 导入报告",
    "",
    `设计系统：${m.system.name}（\`${m.system.id}\`）· 转化：${m.converter.name} ${m.converter.version} · 工具包 ${m.kit} · 生成时间：${m.createdAt}`,
    "",
    `源规范：${m.sourceSpec.name}${m.sourceSpec.version ? ` ${m.sourceSpec.version}` : ""}（${m.sourceSpec.via}）`,
    "",
    "## 组件与 Pattern",
    "",
    `组件 ${m.components.length} 个、Pattern ${m.patterns.length} 个。`,
    "",
    ...m.components.map((c) => `- ${c}`),
    ...m.patterns.map((p) => `- Pattern：${p}`),
    "",
    "## 自动处理",
    "",
    ...r ? [
      `- 源规范里写死的尺寸原样保留：${r.literalsKept ?? 0} 处（不转成 Token，也不补造 Token）`,
      ...byKind("加外层").map((e) => `- ${e.component}：${e.detail}`),
      ...byKind("去掉无效类").map((e) => `- ${e.component}：${e.detail}`),
      ...byKind("组合排除").map((e) => `- ${e.component}：${e.detail}`)
    ] : ["- 无"],
    "",
    "## 推断待审核",
    "",
    ...waived.length || others.length ? [...waived.map(line), ...others.map(line)] : ["- 无"],
    "",
    "## 处理不了的",
    "",
    ...v.errors.length || byKind("组合未迁移").length ? [...v.errors.map(line), ...byKind("组合未迁移").map((e) => `- ${e.component}：${e.detail}`)] : ["- 无"],
    ""
  ].join(`
`);
}
function openPackage2(p) {
  if (statSync5(p).isDirectory())
    return { dir: p, cleanup: () => {} };
  const tmp = mkdtempSync4(path13.join(os5.tmpdir(), "dskit-pkg-"));
  const r = spawnSync3("unzip", ["-q", "-o", p, "-d", tmp], { encoding: "utf8" });
  if (r.status !== 0) {
    rmSync6(tmp, { recursive: true, force: true });
    throw new Error(`解压失败：${r.stderr || r.error?.message}`);
  }
  const entries = readdirSync7(tmp).filter((x) => !x.startsWith("__MACOSX"));
  const dir = !existsSync9(path13.join(tmp, "manifest.json")) && entries.length === 1 ? path13.join(tmp, entries[0]) : tmp;
  return { dir, cleanup: () => rmSync6(tmp, { recursive: true, force: true }) };
}
function checkPackage2(dir) {
  const rej = (code, message, file = "manifest.json", p = "") => ({ ok: false, rejected: [{ code, level: "error", file, path: p, message }] });
  const mf = path13.join(dir, "manifest.json");
  if (!existsSync9(mf))
    return rej("IMPORT_MANIFEST", "包里没有 manifest.json");
  let m;
  try {
    m = JSON.parse(readFileSync10(mf, "utf8"));
  } catch {
    return rej("IMPORT_MANIFEST", "manifest.json 不是合法 JSON");
  }
  if (m.format !== PACKAGE_FORMAT2)
    return rej("IMPORT_FORMAT", `不支持的格式版本 ${m.format ?? "（缺失）"}，支持：${PACKAGE_FORMAT2}`, "manifest.json", "/format");
  const schema = schemaIssues("dsimport", m, "manifest.json");
  if (schema.length)
    return { ok: false, manifest: m, rejected: schema.map((i) => ({ ...i, code: "IMPORT_MANIFEST" })) };
  if (m.kit.split(".")[0] !== KIT_VERSION.split(".")[0])
    return rej("IMPORT_KIT_VERSION", `包由工具包 ${m.kit} 生成，后台是 ${KIT_VERSION}，主版本不同`, "manifest.json", "/kit");
  const src = path13.join(dir, "source");
  if (!existsSync9(path13.join(src, "system.json")))
    return rej("IMPORT_MANIFEST", "包里没有 source/system.json", "source/system.json");
  if (!existsSync9(path13.join(dir, REPORT_FILE2)))
    return rej("IMPORT_MANIFEST", `包里没有 ${REPORT_FILE2}`, REPORT_FILE2);
  const hash = contentHash2(src);
  if (hash !== m.contentHash)
    return rej("IMPORT_HASH", `内容哈希不一致（清单 ${m.contentHash}，实际 ${hash}）：包在生成后被改动过`, "manifest.json", "/contentHash");
  const sys = JSON.parse(readFileSync10(path13.join(src, "system.json"), "utf8"));
  if (sys.id !== m.system.id || sys.name !== m.system.name)
    return rej("IMPORT_MANIFEST", `清单里的设计系统 ${m.system.id}「${m.system.name}」和 source/system.json 不一致`, "manifest.json", "/system");
  for (const sub of ["components", "patterns"]) {
    const actual = itemsOf2(src, sub), listed = [...m[sub]].sort();
    if (JSON.stringify(actual) !== JSON.stringify(listed)) {
      const miss = actual.filter((x) => !listed.includes(x)), extra = listed.filter((x) => !actual.includes(x));
      return rej("IMPORT_MANIFEST", `清单的 ${sub} 和文件不一致：${[...miss.map((x) => `多出文件 ${x}`), ...extra.map((x) => `缺少文件 ${x}`)].join("；")}`, "manifest.json", `/${sub}`);
    }
  }
  const v = validateSource(src);
  const hard = v.errors.filter((i) => REJECT_CODES2.has(i.code));
  if (hard.length)
    return { ok: false, manifest: m, validation: v, rejected: hard.map((i) => ({ ...i, code: "IMPORT_INVALID", message: `${i.code}：${i.message}` })) };
  return { ok: true, manifest: m, rejected: [], validation: v };
}

// src/migrate/v6.ts
init_tpl();
import { createHash as createHash5 } from "node:crypto";
import { existsSync as existsSync12, mkdirSync as mkdirSync7, readFileSync as readFileSync13, readdirSync as readdirSync10, rmSync as rmSync8, writeFileSync as writeFileSync8 } from "node:fs";
import path16 from "node:path";

// src/migrate/prototype.ts
import { existsSync as existsSync10, mkdirSync as mkdirSync5, readFileSync as readFileSync11, readdirSync as readdirSync8, rmSync as rmSync7, writeFileSync as writeFileSync6, statSync as statSync6 } from "node:fs";
import path14 from "node:path";
import { createHash as createHash3 } from "node:crypto";
var specNameOf = (LEGACY) => {
  try {
    const m = JSON.parse(readFileSync11(path14.join(LEGACY, "_trace/manifest.json"), "utf8"));
    return m.name ? `${m.name}${m.source ? `（${m.source}）` : ""}` : "未登记的源规范";
  } catch {
    return "未登记的源规范";
  }
};
var FAMILIES = ["color", "spacing", "radius", "typography", "shadow", "other"];
function normalizeV6Tokens(v6) {
  const strip = (x) => x.replace(/^--/, "");
  const taken = new Set;
  for (const fam of FAMILIES) {
    for (const g of v6[fam]?.groups ?? [])
      for (const t of g.tokens ?? []) {
        if (t.token)
          taken.add(strip(t.token));
        for (const r of Object.values(t.refs ?? {}))
          if (typeof r === "string")
            taken.add(strip(r));
      }
    for (const f of v6[fam]?.families ?? [])
      if (f.token)
        taken.add(strip(f.token));
  }
  const free = (base) => {
    let n = base, i = 2;
    while (taken.has(n))
      n = `${base}-${i++}`;
    taken.add(n);
    return n;
  };
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "base";
  const notes = { derived: [], usage: new Map, unmapped: [] };
  for (const fam of FAMILIES) {
    const groups = v6[fam]?.groups ?? [];
    groups.forEach((g, gi) => {
      const gid = /^[a-z0-9][a-z0-9-]*$/.test(g.id) ? `${fam}-${g.id}` : `${fam}-${gi + 1}`;
      for (const t of g.tokens ?? []) {
        if (t.token) {
          if (t.fontSize === undefined)
            continue;
          const sfx = strip(t.token).replace(/^(font-size|text|font|fs)-/, "");
          t.refs ??= { fontSize: t.token };
          t.refs.fontSize ??= t.token;
          if (t.lineHeight != null && t.lineHeight !== "" && !t.refs.lineHeight) {
            t.refs.lineHeight = free(`font-line-height-${sfx}`);
            notes.derived.push({ name: t.refs.lineHeight, group: gid, from: `${strip(t.token)} 的行高 ${t.lineHeight}` });
          }
          if (t.fontWeight != null && t.fontWeight !== "" && !t.refs.fontWeight) {
            t.refs.fontWeight = free(`${strip(t.token)}-font-weight`);
            notes.derived.push({ name: t.refs.fontWeight, group: gid, from: `${strip(t.token)} 的字重 ${t.fontWeight}` });
          }
          continue;
        }
        if (t.ref && (t.kind === "usage" || t.name)) {
          const r = strip(t.ref);
          notes.usage.set(r, [...notes.usage.get(r) ?? [], t.name ?? ""].filter(Boolean));
          continue;
        }
        notes.unmapped.push(`${g.label ?? g.id}：${t.name ?? "（无名）"}`);
      }
    });
    const famGroup = (() => {
      const i = groups.findIndex((g2) => g2.kind === "styles");
      const g = groups[Math.max(0, i)];
      return g ? /^[a-z0-9][a-z0-9-]*$/.test(g.id) ? `${fam}-${g.id}` : `${fam}-${Math.max(0, i) + 1}` : `${fam}-styles`;
    })();
    for (const f of v6[fam]?.families ?? []) {
      if (f.token || !f.stack)
        continue;
      f.token = free(`font-family-${slug(f.name ?? f.stack.split(",")[0])}`);
      notes.derived.push({ name: f.token, group: famGroup, from: `字体家族 ${f.name ?? f.stack}` });
    }
  }
  return notes;
}
function migratePrototype(PROTO, LEGACY, OUT, opts = {}) {
  const read = (p) => JSON.parse(readFileSync11(p, "utf8"));
  const write = (rel, data) => {
    const p = path14.join(OUT, rel);
    mkdirSync5(path14.dirname(p), { recursive: true });
    writeFileSync6(p, typeof data === "string" ? data : JSON.stringify(data, null, 2) + `
`);
  };
  const uid = (prefix, s) => `${prefix}_${createHash3("sha1").update(s).digest("hex").slice(0, 8)}`;
  if (existsSync10(OUT))
    rmSync7(OUT, { recursive: true });
  const report = {};
  const protoSystem = read(path14.join(PROTO, "system.json"));
  const agent = read(path14.join(LEGACY, "_trace/agent.json"));
  const list = (v) => Array.isArray(v) ? v : String(v ?? "").split("、").filter(Boolean);
  const system = {
    $schema: "octo-design-system/1",
    id: protoSystem.id,
    name: protoSystem.name,
    prefix: protoSystem.prefix,
    domain: agent.domain,
    texts: {
      summary: protoSystem.texts?.summary ?? agent.summary,
      ...protoSystem.texts?.intro ? { intro: protoSystem.texts.intro } : agent.intro ? { intro: agent.intro } : {},
      ...agent.skillDescription ? { skillDescription: agent.skillDescription } : {},
      askExamples: list(agent.askExamples),
      makeExamples: list(agent.makeExamples),
      specialExamples: list(agent.specialExamples)
    },
    themes: ["light"],
    styleMode: agent.styleMode === "tailwind" || /tailwindcss/i.test(existsSync10(path14.join(LEGACY, "data/preview.css")) ? readFileSync11(path14.join(LEGACY, "data/preview.css"), "utf8").slice(0, 400) : "") ? "vendored" : "rules",
    domainRules: [],
    workflows: [],
    provenance: { importedFrom: opts.specName ?? specNameOf(LEGACY), importer: "octo-ds-kit migrate fromPrototype", at: new Date().toISOString().slice(0, 10) }
  };
  write("system.json", system);
  const v6 = read(path14.join(LEGACY, "data/token.json"));
  const v6Notes = normalizeV6Tokens(v6);
  const CATEGORY = { color: "color", spacing: "spacing", radius: "radius", typography: "typography", shadow: "shadow" };
  const groups = [];
  const where = new Map;
  let order = 0;
  for (const fam of ["color", "spacing", "radius", "typography", "shadow", "other"]) {
    (v6[fam]?.groups ?? []).forEach((g, i) => {
      const id = /^[a-z0-9][a-z0-9-]*$/.test(g.id) ? `${fam}-${g.id}` : `${fam}-${i + 1}`;
      const category = CATEGORY[fam] ?? (g.id.startsWith("border") ? "border" : "other");
      groups.push({ id, label: g.label, category, ...g.heading ? { heading: g.heading } : {}, order: ++order });
      for (const t of g.tokens)
        if (t.token)
          t.token = t.token.replace(/^--/, "");
      for (const t of g.tokens)
        if (t.token && !where.has(t.token))
          where.set(t.token, { group: id, family: fam, kind: g.kind, desc: t.desc, src: t.src });
    });
  }
  for (const d of v6Notes.derived)
    if (!where.has(d.name))
      where.set(d.name, { group: d.group, family: "typography", desc: `源规范：${d.from}` });
  groups.push({ id: "other-ungrouped", label: "其他", category: "other", order: ++order });
  const typeOf = (name, value, family) => {
    if (/^font-family/.test(name))
      return "fontFamily";
    if (/^font-weight/.test(name))
      return "fontWeight";
    if (family === "shadow" || /^shadow/.test(name))
      return "shadow";
    if (family === "color" || /^#|^rgba?\(|^hsla?\(/.test(value))
      return "color";
    if (/^-?[\d.]+(px|rem|em|%)$/.test(value) || /^calc\(/.test(value))
      return "dimension";
    if (/^-?[\d.]+$/.test(value))
      return "number";
    return "other";
  };
  const proto = read(path14.join(PROTO, "tokens.json")).tokens;
  const tokens = {};
  const ungrouped = [];
  const madeUp = new Map;
  for (const [name, t] of Object.entries(proto)) {
    if (t.addedAtImport) {
      madeUp.set(name, t.$value);
      continue;
    }
    const w = where.get(name);
    const literal = t.$value.startsWith("{") ? proto[t.$value.slice(1, -1)]?.$value ?? "" : t.$value;
    const group = w?.group ?? (/^font-(family|line-height)/.test(name) ? "typography-styles" : (ungrouped.push(name), "other-ungrouped"));
    tokens[name] = {
      uid: uid("tk", name),
      $type: typeOf(name, literal, w?.family),
      $value: t.$value,
      group,
      tier: w?.kind === "palette" ? "primitive" : "semantic",
      ...w?.desc ? { description: w.desc } : {},
      ...w?.src || t.linkedAtImport ? { meta: { ...w?.src ? { src: w.src } : {}, ...t.linkedAtImport ? { linkedAtImport: true } : {} } } : {}
    };
  }
  const usageLost = [];
  for (const [ref, names] of v6Notes.usage) {
    const t = tokens[ref];
    if (!t) {
      usageLost.push(...names.map((n) => `${n} → ${ref}`));
      continue;
    }
    const used = `常用：${names.join("、")}`;
    t.description = t.description ? `${t.description}；${used}` : used;
  }
  for (const t of Object.values(tokens)) {
    const r = typeof t.$value === "string" && /^\{(.+)\}$/.exec(t.$value)?.[1];
    if (r && tokens[r])
      t.$type = tokens[r].$type;
  }
  write("tokens.json", { $schema: "octo-tokens/2", groups: groups.filter((g) => Object.values(tokens).some((t) => t.group === g.id)), tokens });
  report.tokens = { total: Object.keys(tokens).length, groups: groups.length, ungrouped, derived: v6Notes.derived.map((d) => `${d.name}（${d.from}）`), unmapped: [...v6Notes.unmapped, ...usageLost.map((x) => `用法条目指向不存在的 Token：${x}`)] };
  const base = read(path14.join(PROTO, "styles/base.json"));
  for (const r of base.rules)
    for (const d of r.declarations)
      d.value = d.value.replace(/var\(\s*--([\w-]+)\s*\)/g, (m, n) => madeUp.get(n) ?? m);
  write("styles/base.json", { $schema: "octo-styles/1", rules: base.rules });
  write("tokens.json", { $schema: "octo-tokens/2", groups: groups.filter((g) => Object.values(tokens).some((t) => t.group === g.id)), tokens });
  const valueOf = (n, seen = []) => {
    const v = tokens[n]?.$value;
    if (typeof v !== "string" || seen.includes(n))
      return;
    const r = /^\{(.+)\}$/.exec(v)?.[1];
    return r ? valueOf(r, [...seen, n]) : v;
  };
  const semanticByHex = new Map;
  for (const n of Object.keys(tokens)) {
    const v = valueOf(n);
    if (tokens[n].tier === "semantic" && v && /^#[0-9a-f]{6}$/i.test(v))
      semanticByHex.set(v.toLowerCase(), [...semanticByHex.get(v.toLowerCase()) ?? [], n]);
  }
  let textRefs = 0;
  const withRefs = (text) => text.replace(/`([a-z][a-z0-9-]*)`(\s*[（(]?\s*)(#[0-9A-Fa-f]{6})\b/g, (m, name, gap, hex) => valueOf(name)?.toLowerCase() === hex.toLowerCase() ? (textRefs++, `\`${name}\`${gap}{${name}}`) : m).replace(/(?<![{\w])#[0-9A-Fa-f]{6}\b/g, (hex) => {
    const hits = semanticByHex.get(hex.toLowerCase()) ?? [];
    const pick = hits.includes("color-brand") ? "color-brand" : hits.length === 1 ? hits[0] : undefined;
    return pick ? (textRefs++, `{${pick}}`) : hex;
  });
  const docs = [];
  if (existsSync10(path14.join(LEGACY, "data/design.md"))) {
    write("guides/design.md", withRefs(readFileSync11(path14.join(LEGACY, "data/design.md"), "utf8")));
    docs.push({ id: "design", file: "design.md", title: "设计原则", targets: ["site.overview"] });
  }
  if (existsSync10(path14.join(PROTO, "guides/README.md"))) {
    write("guides/README.md", withRefs(readFileSync11(path14.join(PROTO, "guides/README.md"), "utf8")));
    docs.push({ id: "agent-readme", file: "README.md", title: "设计手册", targets: ["agent.readme"] });
  }
  write("guides/index.json", { $schema: "octo-guides/1", docs });
  const INTERACTION = { hover: "hover", pressed: "active", focus: "focus" };
  const categories = new Map;
  const compRoot = path14.join(PROTO, "components");
  for (const cat of readdirSync8(compRoot).filter((c) => statSync6(path14.join(compRoot, c)).isDirectory())) {
    for (const id of readdirSync8(path14.join(compRoot, cat))) {
      const p = path14.join(compRoot, cat, id, "component.json");
      if (!existsSync10(p))
        continue;
      const c = read(p);
      const [pk, prop] = Object.entries(c.props)[0];
      const stateData = Object.fromEntries(Object.entries(c.stateData).map(([k, v]) => {
        const { selectTarget: _drop, ...rest } = v;
        return [k, rest];
      }));
      const selectOn = Object.entries(c.stateData).filter(([, v]) => v.selectTarget).map(([k]) => k);
      const out = {
        $schema: "octo-component/1",
        uid: `cp_${id.replace(/-/g, "_")}`,
        id,
        name: c.name,
        enName: c.enName,
        category: cat,
        status: "stable",
        props: [{ key: pk, label: prop.label, values: prop.values, default: prop.default }],
        states: {
          key: c.states.key,
          label: c.states.label,
          default: c.states.default,
          values: c.states.values.map((s) => ({ ...s, ...INTERACTION[s.value] ? { interaction: INTERACTION[s.value] } : {} }))
        },
        template: c.template,
        ...c.data && Object.keys(c.data).length ? { data: c.data } : {},
        propData: { [pk]: c.variantData },
        stateData,
        ...Object.keys(c.overrides ?? {}).length ? {
          overrides: Object.entries(c.overrides).map(([key, data]) => {
            const { _why, ...rest } = data;
            return { when: Object.fromEntries(key.split("&").map((kv) => kv.split("="))), data: rest, why: String(_why ?? "源规范预览的特例") };
          })
        } : {},
        ...c.collection ? { collection: { name: c.collection.name, items: c.collection.texts.map((text) => ({ text })), selectedIndex: c.collection.selectedIndex, stateTarget: c.collection.stateTarget, ...selectOn.length ? { selectOn } : {} } } : {},
        styles: { mode: c.styles.mode === "vendored" ? "vendored" : "rules", rules: c.styles.rules },
        docs: { summary: c.docs.summary, parts: c.docs.parts ?? [], use: c.docs.use ?? [], dont: c.docs.dont ?? [] },
        ...c.design?.pixso ? { design: { pixso: c.design.pixso } } : {},
        meta: { src: c.meta?.src, migratedFrom: "prototype" }
      };
      write(`components/${cat}/${id}/component.json`, out);
      categories.set(cat, [...categories.get(cat) ?? [], id]);
    }
  }
  const v6Index = existsSync10(path14.join(LEGACY, "data/components/index.json")) ? read(path14.join(LEGACY, "data/components/index.json")) : null;
  const v6Order = (v6Index?.groups ?? v6Index?.categories ?? []).map((g) => g.label ?? g.id ?? g.name);
  const index = {
    $schema: "octo-index/1",
    categories: [...categories].map(([id, items]) => ({ id, label: id, order: v6Order.includes(id) ? v6Order.indexOf(id) + 1 : 99, items: items.sort() })).sort((a, b) => a.order - b.order)
  };
  write("components/index.json", index);
  report.components = [...categories];
  report.textRefs = textRefs;
  return report;
}

// src/migrate/storybook.ts
init_io();
init_validate();
init_unify();
init_render();
import { createHash as createHash4 } from "node:crypto";
import { copyFileSync, existsSync as existsSync11, mkdirSync as mkdirSync6, readdirSync as readdirSync9, readFileSync as readFileSync12, writeFileSync as writeFileSync7 } from "node:fs";
import path15 from "node:path";
function isStorybookWorkDir(LEGACY) {
  const css = path15.join(LEGACY, "data/preview.css");
  if (!existsSync11(css))
    return false;
  const head = readFileSync12(css, "utf8").slice(0, 400);
  const agent = existsSync11(path15.join(LEGACY, "_trace/agent.json")) ? JSON.parse(readFileSync12(path15.join(LEGACY, "_trace/agent.json"), "utf8")) : {};
  return agent.styleMode === "tailwind" || /tailwindcss/i.test(head);
}
var slug = (v) => String(v).replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "v";
var kebab2 = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
var text = (x) => (typeof x === "string" ? x : x?.t ?? "").trim();
var uid = (id) => `cp_${createHash4("sha256").update(`component:${id}`).digest("hex").slice(0, 12)}`;
var knownVars;
var droppedVars = new Map;
var fixStyle = (style) => {
  if (!knownVars)
    return style;
  return style.split(";").filter((d) => {
    const bad = [...d.matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]).filter((v) => !v.startsWith("tw-") && !knownVars.has(v));
    for (const v of bad)
      droppedVars.set(v, (droppedVars.get(v) ?? 0) + 1);
    return !bad.length;
  }).join(";").trim();
};
function hostContent(html, hostClass = "pv-host") {
  const body2 = html.slice(Math.max(0, html.search(/<body[\s>]/)));
  const find = (nodes2) => {
    for (const n of nodes2) {
      if (!isEl(n))
        continue;
      if ((n.attrs.find((a) => a[0] === "class")?.[1] ?? "").split(/\s+/).includes(hostClass))
        return n;
      const hit = find(n.children);
      if (hit)
        return hit;
    }
  };
  const host = find(parseHtml(body2.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "")));
  if (!host)
    throw new Error(`预览里没有 .${hostClass}`);
  const clean = (n) => {
    if (!isEl(n))
      return n;
    const attrs = n.attrs.filter(([k]) => !k.startsWith("data-pv-")).map(([k, v]) => k === "class" && v !== null ? [k, v.split(/\s+/).filter((c) => c && !c.startsWith("pv-")).join(" ")] : [k, v]).map(([k, v]) => k === "style" && v ? [k, fixStyle(v)] : [k, v]).filter(([k, v]) => !((k === "class" || k === "style") && v === ""));
    const out = { ...n, attrs, children: n.children.map(clean) };
    if (n.tag === "svg" && /\s(?:fill|stroke|stop-color)="(?:#|rgba?\()/i.test(serializeHtml([out])) && !out.attrs.some(([k]) => k === "data-ds-source"))
      out.attrs = [...out.attrs, ["data-ds-source", null]];
    return out;
  };
  const nodes = host.children.map(clean).filter((n) => !("text" in n) || n.text.trim());
  const elements = nodes.filter(isEl);
  if (elements.length === 1 && nodes.length === 1)
    return nodes;
  return [{ tag: "div", attrs: [["style", "display:contents"]], self: false, children: nodes }];
}
var WAIVE = {
  PARADIGM_LITERAL_COLOR: "源组件库渲染出的行内颜色，原样保留（Tailwind 模式）",
  PARADIGM_CLASS_UNDEFINED: "源组件库的标记类（如 group、peer）或运行时类，本身没有样式",
  PARADIGM_STATES: "源规范的预览没有画这些状态，迁移不补造",
  PARADIGM_DOCS: "源规范没有写用途 / 使用规则（转化报告已记录），待设计补充"
};
function migrateStorybook(LEGACY, OUT) {
  const read = (p) => JSON.parse(readFileSync12(path15.join(LEGACY, p), "utf8"));
  const agent = existsSync11(path15.join(LEGACY, "_trace/agent.json")) ? read("_trace/agent.json") : {};
  const cssFile = (agent.cssFile ?? "vendor.css").replace(/[^\w.-]/g, "") || "vendor.css";
  mkdirSync6(path15.join(OUT, "assets"), { recursive: true });
  copyFileSync(path15.join(LEGACY, "data/preview.css"), path15.join(OUT, "assets", cssFile));
  const sysFile = path15.join(OUT, "system.json");
  const sys = JSON.parse(readFileSync12(sysFile, "utf8"));
  sys.styleMode = "vendored";
  sys.assets = { ...sys.assets ?? {}, vendoredCss: [cssFile] };
  writeFileSync7(sysFile, JSON.stringify(sys, null, 2) + `
`);
  const tokenDoc = JSON.parse(readFileSync12(path15.join(OUT, "tokens.json"), "utf8"));
  const vendored = readFileSync12(path15.join(OUT, "assets", cssFile), "utf8");
  knownVars = new Set([
    ...Object.entries(tokenDoc.tokens).flatMap(([n, t]) => typeof t.$value === "object" && t.$value ? [n, ...Object.keys(t.$value).map((k) => `${n}-${k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`)] : [n]),
    ...[...vendored.matchAll(/(?:^|[{;\s])--([\w-]+)\s*:/g)].map((m) => m[1])
  ]);
  droppedVars.clear();
  const ix = read("data/components/index.json");
  const categories = new Map;
  const report = [];
  const written = [];
  for (const item of ix.items) {
    const dir = path15.dirname(item);
    const spec = read(`data/components/${item}`);
    const pv = read(`data/components/${dir}/preview.json`);
    const id = kebab2(spec.name);
    const variants = pv.variants ?? [];
    const st = pv.states && "options" in pv.states ? pv.states : undefined;
    const stateKey = st?.key ?? (variants.some((v) => v.key === "state") ? "status" : "state");
    const props = variants.map((v) => ({
      key: v.key,
      label: v.label,
      values: v.options.map((o) => ({ value: slug(o.value), label: String(o.label) })),
      default: slug(pv.default[v.key] ?? v.options[0].value)
    }));
    const states = st ? { key: st.key, label: st.label, default: slug(pv.default[st.key] ?? st.options[0].value), values: st.options.map((o) => ({ value: slug(o.value), label: String(o.label) })) } : { key: stateKey, label: "状态", default: "default", values: [{ value: "default", label: "默认" }] };
    const toWhen = (key) => {
      const w = {};
      for (const kv of key.split("&").filter(Boolean)) {
        const [k, v] = kv.split("=");
        w[k] = slug(v);
      }
      if (!st)
        w[stateKey] = "default";
      return w;
    };
    const rows = Object.entries(pv.combos).map(([key, file2]) => ({ when: toWhen(key), nodes: hostContent(readFileSync12(path15.join(LEGACY, "data/components", dir, file2), "utf8")) }));
    const { template, values } = inferTemplate(rows.map((r) => r.nodes), id);
    const axes = [...props.map((p) => p.key), states.key];
    const f = factor(rows.map((r, i) => ({ when: r.when, v: values[i] })), axes);
    const all = axes.reduce((acc, k) => acc.flatMap((w) => (k === states.key ? states.values : props.find((p) => p.key === k).values).map((v) => ({ ...w, [k]: v.value }))), [{}]);
    const have = new Set(rows.map((r) => JSON.stringify(axes.map((k) => r.when[k]))));
    const whyOf = (w) => {
      const hit = Object.entries(pv.omitted ?? {}).find(([k]) => JSON.stringify(axes.map((a) => toWhen(k)[a])) === JSON.stringify(axes.map((a) => w[a])));
      return hit?.[1].why ?? "源规范的预览没有画这个组合";
    };
    const exclude = all.filter((w) => !have.has(JSON.stringify(axes.map((k) => w[k])))).map((w) => ({ when: w, why: whyOf(w) }));
    const summary = text(spec.summary) || `${spec.title} ${spec.name}`;
    const c = {
      $schema: "octo-component/1",
      uid: uid(id),
      id,
      name: spec.title,
      enName: spec.name,
      category: spec.group,
      status: "stable",
      props,
      states,
      template,
      ...Object.keys(f.data).length ? { data: f.data } : {},
      propData: Object.fromEntries(props.map((p) => [p.key, Object.fromEntries(p.values.map((v) => [v.value, f.axisData[p.key]?.[v.value] ?? {}]))])),
      stateData: Object.fromEntries(states.values.map((v) => [v.value, f.axisData[states.key]?.[v.value] ?? {}])),
      ...f.overrides.length ? { overrides: f.overrides.map((o) => ({ when: o.when, data: o.data, why: "沿用源组件库的预览：这个组合和按维度推出的值不同" })) } : {},
      ...exclude.length ? { exclude } : {},
      styles: { mode: "vendored", rules: [] },
      preview: { width: 1440 },
      docs: { summary, use: (spec.use ?? []).map(text).filter(Boolean), ...spec.dont?.length ? { dont: spec.dont.map(text).filter(Boolean) } : {} },
      meta: { importedFrom: `data/components/${dir}`, styleMode: "tailwind" }
    };
    const mismatch = rows.filter((r) => {
      try {
        return canonical(parseHtml(renderCombo(c, r.when, { attrs: false }).html)) !== canonical(r.nodes);
      } catch {
        return true;
      }
    }).map((r) => Object.values(r.when).join("/"));
    const file = `components/${spec.group}/${id}/component.json`;
    written.push({ file, c });
    categories.set(spec.group, [...categories.get(spec.group) ?? [], id]);
    report.push({ component: id, combos: rows.length, excluded: exclude.length, templateChars: template.length, waived: [], errors: mismatch.length ? [`RENDER_MISMATCH ${mismatch.length} 个组合渲染结果和源预览不同：${mismatch.slice(0, 3).join("、")}`] : [] });
  }
  const write = (rel, data) => {
    mkdirSync6(path15.dirname(path15.join(OUT, rel)), { recursive: true });
    writeFileSync7(path15.join(OUT, rel), JSON.stringify(data, null, 2) + `
`);
  };
  const index = { $schema: "octo-index/1", categories: ix.groups.filter((g) => categories.has(g)).map((g, i) => ({ id: g, label: g, order: i + 1, items: categories.get(g) })) };
  write("components/index.json", index);
  for (const w of written)
    write(w.file, w.c);
  const src = loadSource(OUT);
  const ctx = contextOf(src);
  for (const w of written) {
    const r = validateComponent(w.c, w.file, ctx);
    const codes = [...new Set(r.errors.map((e) => e.code))];
    const waive = codes.filter((code) => WAIVE[code]);
    if (waive.length) {
      w.c.waivers = waive.map((code) => ({ code, why: WAIVE[code] }));
      write(w.file, w.c);
    }
    const row = report.find((x) => x.component === w.c.id);
    row.waived = waive;
    row.errors = [...row.errors, ...r.errors.filter((e) => !WAIVE[e.code]).map((e) => `${e.code} ${e.message}`)];
  }
  const patterns = [];
  if (existsSync11(path15.join(LEGACY, "data/patterns/index.json"))) {
    const pix = read("data/patterns/index.json");
    const cats = new Map;
    for (const item of pix.items) {
      const dir = path15.dirname(item);
      const spec = read(`data/patterns/${item}`);
      const page = readdirSync9(path15.join(LEGACY, "data/patterns", dir)).find((f) => f.endsWith(".html"));
      if (!page)
        continue;
      const raw2 = readFileSync12(path15.join(LEGACY, "data/patterns", dir, page), "utf8");
      const width = Number(/data-w="(\d+)"/.exec(raw2)?.[1] ?? 1440);
      const html = serializeHtml(hostContent(raw2, "pv-story"));
      const id = kebab2(spec.name);
      const pt = {
        $schema: "octo-pattern/1",
        uid: `pt_${createHash4("sha256").update(`pattern:${id}`).digest("hex").slice(0, 12)}`,
        id,
        name: spec.title,
        category: spec.group,
        status: "stable",
        layout: { region: "page", tag: "div", children: [{ html }] },
        contentArea: "page",
        docs: {
          summary: text(spec.summary) || `${spec.title} ${spec.name}`,
          ...spec.use?.length ? { useWhen: spec.use.map(text).filter(Boolean) } : {},
          ...spec.parts?.length ? { structure: spec.parts.map((x) => `${x.part ? `${x.part}：` : ""}${text(x)}`).filter(Boolean) } : {}
        },
        preview: { width },
        meta: { importedFrom: `data/patterns/${dir}`, styleMode: "tailwind" }
      };
      write(`patterns/${spec.group}/${id}/pattern.json`, pt);
      cats.set(spec.group, [...cats.get(spec.group) ?? [], id]);
      patterns.push({ pattern: id, chars: html.length });
    }
    write("patterns/index.json", { $schema: "octo-index/1", categories: pix.groups.filter((g) => cats.has(g)).map((g, i) => ({ id: g, label: g, order: i + 1, items: cats.get(g) })) });
  }
  knownVars = undefined;
  const exceptions = [...droppedVars].map(([v, n]) => ({ kind: "undefined-variable", detail: `源预览里 ${n} 处用了不存在的变量 --${v}，浏览器本就忽略这些声明；迁移时删去，显示不变` }));
  return { styleMode: "vendored", cssFile, components: report, patterns, exceptions };
}

// src/migrate/v6.ts
import os6 from "node:os";
import { mkdtempSync as mkdtempSync5 } from "node:fs";

// src/migrate/states.ts
init_render();
var STATE_CLASS = { hover: "hover", active: "active", focus: "focus" };
var decls = (style) => style.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
  const i = d.indexOf(":");
  return [d.slice(0, i).trim(), d.slice(i + 1).trim()];
});
var styleOf = (ds) => ds.map(([p, v]) => `${p}:${v}`).join(";");
var isStyle = (v) => typeof v === "string" && /^[\w-]+\s*:/.test(v.trim());
function extractInlineStates(input, baseRules = []) {
  const c = structuredClone(input);
  const changed = [];
  const skipped = [];
  if (c.styles.mode === "vendored")
    return { component: c, changed, skipped };
  const missing = interactionClasses(c, [...c.styles.rules, ...baseRules]).missing;
  const root = /^\.([A-Za-z_][\w-]*)/.exec(c.styles.rules[0]?.selector ?? "")?.[1] ?? c.id;
  for (const m of missing) {
    const s = c.states.values.find((v) => v.value === m.state);
    const cls2 = STATE_CLASS[s.interaction ?? ""];
    const def = input.stateData[input.states.default] ?? {};
    const cur = input.stateData[s.value] ?? {};
    const keys = [...new Set([...Object.keys(def), ...Object.keys(cur)])].filter((k2) => JSON.stringify(def[k2]) !== JSON.stringify(cur[k2]));
    if (!cls2) {
      skipped.push({ ...m, why: "不是悬停 / 按下 / 聚焦" });
      continue;
    }
    if (keys.length !== 1 || !isStyle(def[keys[0]]) || !isStyle(cur[keys[0]])) {
      skipped.push({ ...m, why: keys.length ? `这个状态改了 ${keys.length} 处（多个元素联动或文案也变），属于交互行为，需要交互脚本` : "和默认状态完全一样" });
      continue;
    }
    const k = keys[0];
    const before = new Map(decls(def[k])), after = decls(cur[k]);
    const diff = after.filter(([p, v]) => before.get(p) !== v);
    if (!diff.length || diff.some(([p]) => !before.has(p))) {
      skipped.push({ ...m, why: "差异里有默认状态没有的属性" });
      continue;
    }
    const tagRe = new RegExp(`<([a-zA-Z][\\w-]*)([^>]*?)\\sstyle="\\{\\{${k}\\}\\}"([^>]*)>`);
    const hit = tagRe.exec(c.template);
    if (!hit) {
      skipped.push({ ...m, why: `模板里找不到 style="{{${k}}}"` });
      continue;
    }
    const [open, tag, pre, post] = hit;
    const attrs = pre + post;
    const classAttr = /\sclass="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const statics = classAttr.split(/\s+/).filter((x) => x && !x.includes("{{"));
    const isRoot = hit.index === c.template.search(/<[a-zA-Z]/);
    const own = isRoot ? root : statics.length ? null : `${root}-${k.replace(/style/i, "").replace(/\d+$/, "") || "part"}`;
    const selector = isRoot ? `.${root}` : own ? `.${root} .${own}` : `.${root} ${tag}.${statics.join(".")}`;
    const slot = `${k}State`;
    const extra = [own && !isRoot && !classAttr.split(/\s+/).includes(own) ? own : "", classAttr.includes(`{{${slot}}}`) ? "" : `{{${slot}}}`].filter(Boolean).join(" ");
    const newOpen = !extra ? open : classAttr || /\sclass="/.test(attrs) ? open.replace(/\sclass="([^"]*)"/, (_, v) => ` class="${`${v} ${extra}`.trim()}"`) : open.replace(/^<([a-zA-Z][\w-]*)/, `<$1 class="${extra}"`);
    c.template = c.template.replace(open, newOpen);
    const props = new Set(diff.map(([p]) => p));
    const strip = (style) => styleOf(decls(style).filter(([p, v]) => !(props.has(p) && before.get(p) === v)));
    for (const [st, data] of Object.entries(c.stateData)) {
      if (isStyle(data[k]))
        data[k] = st === s.value ? styleOf(decls(data[k]).filter(([p]) => !props.has(p))) : strip(data[k]);
      data[slot] = st === s.value ? cls2 : data[slot] ?? "";
    }
    if (!isRoot && !own) {
      c.template = c.template.replace(new RegExp(`<${tag}(\\s[^>]*?)?\\sclass="([^"]*)"([^>]*?)\\sstyle="([^"{]*)"`, "g"), (all, a = "", klass, b, st) => statics.every((x) => klass.split(/\s+/).includes(x)) ? all.replace(`style="${st}"`, `style="${strip(st)}"`) : all);
    }
    const defaults = diff.map(([p]) => ({ prop: p, value: before.get(p) }));
    const same = c.styles.rules.find((r) => r.selector === selector);
    if (same)
      same.declarations.push(...defaults.filter((d) => !same.declarations.some((x) => x.prop === d.prop)));
    else
      c.styles.rules.push({ selector, declarations: defaults });
    c.styles.rules.push({ selector: `${selector}.${cls2}`, declarations: diff.map(([prop, value]) => ({ prop, value })) });
    changed.push({ ...m, selector, props: [...props] });
  }
  return { component: c, changed, skipped };
}

// src/migrate/v6.ts
init_render();
function prototypeFromV6(LEGACY) {
  const dir = mkdtempSync5(path16.join(os6.tmpdir(), "dskit-proto-"));
  const r = (p) => JSON.parse(readFileSync13(path16.join(LEGACY, p), "utf8"));
  const w = (rel, data) => {
    mkdirSync7(path16.dirname(path16.join(dir, rel)), { recursive: true });
    writeFileSync8(path16.join(dir, rel), typeof data === "string" ? data : JSON.stringify(data, null, 2));
  };
  const agent = r("_trace/agent.json");
  const v6 = r("data/token.json");
  normalizeV6Tokens(v6);
  const tokens = {};
  for (const fam of ["color", "spacing", "radius", "typography", "shadow", "other"]) {
    for (const g of v6[fam]?.groups ?? [])
      for (const t of g.tokens ?? []) {
        if (t.token)
          t.token = t.token.replace(/^--/, "");
        if (t.ref)
          t.ref = t.ref.replace(/^--/, "");
        if (t.refs) {
          for (const k of Object.keys(t.refs))
            if (typeof t.refs[k] === "string")
              t.refs[k] = t.refs[k].replace(/^--/, "");
        }
        if (!t.token || t.series || /[*\s]/.test(t.token) || tokens[t.token])
          continue;
        if (t.fontSize !== undefined) {
          if (t.refs?.fontSize === t.token || !t.refs)
            tokens[t.token] = { $value: t.fontSize };
          if (t.refs?.lineHeight && !tokens[t.refs.lineHeight])
            tokens[t.refs.lineHeight] = { $value: String(t.lineHeight) };
          if (t.refs?.fontWeight && !tokens[t.refs.fontWeight])
            tokens[t.refs.fontWeight] = { $value: String(t.fontWeight) };
          continue;
        }
        if (typeof t.value !== "string")
          continue;
        tokens[t.token] = { $value: t.ref ? `{${t.ref}}` : t.value };
      }
    for (const f of v6[fam]?.families ?? [])
      if (f.token)
        f.token = f.token.replace(/^--/, "");
    for (const f of v6[fam]?.families ?? [])
      if (f.token && !tokens[f.token])
        tokens[f.token] = { $value: f.ref ? `{${f.ref}}` : f.stack };
  }
  w("tokens.json", { tokens });
  const brand = tokens["color-brand"]?.$value;
  const brandHex = brand?.startsWith("{") ? tokens[brand.slice(1, -1)]?.$value : brand;
  const refText = (t) => t && brandHex ? t.replace(new RegExp(brandHex.replace("#", "#?"), "gi"), "{color-brand}").replace(/`color-brand`（\{color-brand\}）/g, "`color-brand`（{color-brand}）") : t;
  w("system.json", { id: agent.id, name: agent.name, prefix: agent.short ?? agent.id, texts: { summary: refText(agent.summary), ...agent.intro ? { intro: refText(agent.intro) } : {} } });
  w("styles/base.json", { rules: [] });
  mkdirSync7(path16.join(dir, "components"), { recursive: true });
  if (existsSync12(path16.join(LEGACY, "_agent/README.md")))
    w("guides/README.md", readFileSync13(path16.join(LEGACY, "_agent/README.md"), "utf8"));
  return dir;
}
function migrateV6(LEGACY, OUT, PROTO, opts = {}) {
  const read = (p) => JSON.parse(readFileSync13(p, "utf8"));
  const write = (rel, data) => {
    const p = path16.join(OUT, rel);
    mkdirSync7(path16.dirname(p), { recursive: true });
    writeFileSync8(p, typeof data === "string" ? data : JSON.stringify(data, null, 2) + `
`);
  };
  if (existsSync12(OUT))
    rmSync8(OUT, { recursive: true });
  const protoDir = PROTO ?? prototypeFromV6(LEGACY);
  const protoReport = migratePrototype(protoDir, LEGACY, OUT, opts);
  if (!PROTO)
    rmSync8(protoDir, { recursive: true, force: true });
  rmSync8(path16.join(OUT, "components"), { recursive: true, force: true });
  if (isStorybookWorkDir(LEGACY)) {
    rmSync8(path16.join(OUT, "patterns"), { recursive: true, force: true });
    return { tokens: read(path16.join(OUT, "tokens.json")).tokens ? Object.keys(read(path16.join(OUT, "tokens.json")).tokens).length : 0, ...migrateStorybook(LEGACY, OUT) };
  }
  const tokensDoc = read(path16.join(OUT, "tokens.json"));
  const tokens = tokensDoc.tokens;
  const report = {};
  let literalsKept = 0;
  const REM = (() => {
    try {
      return Number(read(path16.join(LEGACY, "data/token.json")).remBase) || 16;
    } catch {
      return 16;
    }
  })();
  function tokenizeValue(_prop, value) {
    return value.replace(/(?<![\w.#-])(-?)(\d*\.?\d+)(px|rem|vh|vw)(?![\w-])/g, (m, neg, num2, unit) => {
      if (Number(num2) === 0)
        return m;
      literalsKept++;
      return unit === "rem" ? `${neg}${+(Number(num2) * REM).toFixed(4)}px` : m;
    });
  }
  const tokenizeStyle = (style) => style.split(";").map((d) => d.trim()).filter(Boolean).map((d) => {
    const i = d.indexOf(":");
    return `${d.slice(0, i).trim()}:${tokenizeValue(d.slice(0, i).trim(), d.slice(i + 1).trim())}`;
  }).join(";");
  const keyframes = [];
  const atRulesDropped = [];
  function takeAtRules(text2) {
    let out = "", i = 0;
    for (const m of text2.matchAll(/@(-webkit-)?(keyframes|media|supports|container|layer)\b([^{]*)\{/g)) {
      if (m.index < i)
        continue;
      let depth = 1, j = m.index + m[0].length;
      for (;j < text2.length && depth; j++)
        depth += text2[j] === "{" ? 1 : text2[j] === "}" ? -1 : 0;
      const inner = text2.slice(m.index + m[0].length, j - 1);
      if (m[2] === "keyframes" && !m[1]) {
        const name = m[3].trim();
        if (!keyframes.some((k) => k.name === name))
          keyframes.push({ name, frames: [...inner.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((f) => ({ at: f[1].trim(), declarations: f[2].split(";").map((d) => d.trim()).filter(Boolean).map((d) => ({ prop: d.slice(0, d.indexOf(":")).trim(), value: d.slice(d.indexOf(":") + 1).trim() })) })) });
      } else if (!m[1])
        atRulesDropped.push(`@${m[2]}${m[3]}`.trim());
      out += text2.slice(i, m.index);
      i = j;
    }
    return out + text2.slice(i);
  }
  const css = takeAtRules(readFileSync13(path16.join(LEGACY, "data/preview.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""));
  const v6Rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].flatMap((m, idx) => splitList(m[1]).map((sel) => ({ selector: sel.trim(), body: m[2], first: /\.([A-Za-z_][\w-]*)/.exec(sel)?.[1], joinable: idx })));
  const tokenDupes = [];
  for (const r of v6Rules)
    if (/^(:root|html)$/.test(r.selector))
      r.body = r.body.split(";").filter((d) => {
        const prop = d.slice(0, d.indexOf(":")).trim();
        if (prop.startsWith("--") && tokens[prop.slice(2)]) {
          tokenDupes.push(prop);
          return false;
        }
        return true;
      }).join(";");
  v6Rules.splice(0, v6Rules.length, ...v6Rules.filter((r) => r.body.trim()));
  const definedVars = new Set([...Object.keys(tokens), ...[...css.matchAll(/(?:^|[;{\s])--([\w-]+)\s*:/g)].map((m) => m[1])]);
  const droppedVars2 = new Map;
  const usesUndefined = (d) => {
    const miss = [...d.matchAll(/var\(\s*--([\w-]+)\s*\)/g)].map((m) => m[1]).filter((v) => !definedVars.has(v));
    for (const v of miss)
      droppedVars2.set(v, (droppedVars2.get(v) ?? 0) + 1);
    return miss.length > 0;
  };
  const toRule = (r) => ({
    selector: r.selector,
    declarations: r.body.split(";").map((d) => d.trim()).filter((d) => d && !usesUndefined(d)).map((d) => {
      const i = d.indexOf(":");
      const prop = d.slice(0, i).trim();
      return { prop, value: tokenizeValue(prop, d.slice(i + 1).trim()) };
    })
  });
  const v6Classes = new Set(v6Rules.flatMap((r) => [...r.selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1])));
  const PREFIX = read(path16.join(OUT, "system.json")).prefix;
  const unprefix = (x) => x.replace(new RegExp(`(^|[\\s."'])${PREFIX}-`, "g"), "$1");
  const extraFile = path16.join(LEGACY, "_agent/components.extra.css");
  const extraRules = existsSync12(extraFile) ? [...unprefix(readFileSync13(extraFile, "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m) => toRule({ selector: m[1].trim(), body: m[2] })) : [];
  const extraClasses = new Set(extraRules.flatMap((r) => [...r.selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1])));
  const SRC_DIR = path16.join(LEGACY, "_trace/preview.src");
  const quoteAttrs = (html) => html.replace(/(<[a-zA-Z][^>]*?\s(?:class|style))=([^\s"'>=`][^\s>]*)/g, '$1="$2"');
  const packedRenders = (d) => {
    const dir = path16.join(LEGACY, "data/components", d.component);
    const spec = existsSync12(path16.join(dir, "spec.json")) ? read(path16.join(dir, "spec.json")) : {};
    const file = spec.preview?.file ? path16.join(dir, path16.basename(spec.preview.file)) : undefined;
    const m = file && existsSync12(file) ? /<script type="application\/json" id="pv-data">([\s\S]*?)<\/script>/.exec(readFileSync13(file, "utf8")) : null;
    if (!m)
      return;
    const data = JSON.parse(m[1]);
    const typed = (k, v) => typeof d.default?.[k] === "boolean" ? v === "true" : v;
    return Object.entries(data.combos).map(([key, c]) => ({
      when: Object.fromEntries(key.split("&").filter(Boolean).map((kv) => {
        const [k, v] = kv.split("=");
        return [k, typed(k, decodeURIComponent(v))];
      })),
      html: c.html
    }));
  };
  const v6s = readdirSync10(SRC_DIR).filter((f) => f.endsWith(".json")).sort().map((f) => {
    const d = read(path16.join(SRC_DIR, f));
    if (!d.html && !d.renders?.length) {
      d.renders = packedRenders(d);
      const def = d.renders?.find((r) => Object.entries(d.default ?? {}).every(([k, v]) => r.when[k] === v));
      if (def)
        d.html = def.html;
    }
    d.html = quoteAttrs(d.html ?? "");
    for (const r of d.renders ?? []) {
      r.html = quoteAttrs(r.html);
      r.when ??= {};
    }
    return d;
  });
  const IDENTITY = { button: "btn" };
  const ID_OVERRIDE = { "Dropdown-级联选择器": { id: "cascader", enName: "Cascader" } };
  const kebab3 = (s2) => s2.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  const classesIn2 = (html) => new Set([...html.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/).filter(Boolean)));
  const htmlsOf = (d) => d.renders?.length ? d.renders.map((x) => x.html) : [d.html];
  const pvInMarkup = new Set(v6s.flatMap((d) => htmlsOf(d).flatMap((h) => [...h.matchAll(/\s(data-pv-[\w-]+)/g)].map((m) => m[1]))));
  let previewOnlyDropped = 0;
  for (let k = v6Rules.length - 1;k >= 0; k--) {
    const need = [...v6Rules[k].selector.matchAll(/\[(data-pv-[\w-]+)/g)].map((m) => m[1]);
    if (need.some((a) => !pvInMarkup.has(a))) {
      v6Rules.splice(k, 1);
      previewOnlyDropped++;
    }
  }
  const usedBy = new Map;
  for (const d of v6s)
    for (const c of new Set(htmlsOf(d).flatMap((h) => [...classesIn2(h)])))
      usedBy.set(c, new Set([...usedBy.get(c) ?? [], d.component]));
  const ownerOf = (r) => r.first && usedBy.get(r.first)?.size === 1 ? [...usedBy.get(r.first)][0] : undefined;
  const join2 = (rs) => rs.reduce((acc, r) => {
    const last = acc[acc.length - 1];
    if (last && last.body === r.body && last.joinable === r.joinable)
      last.selector += `,${r.selector}`;
    else
      acc.push({ ...r });
    return acc;
  }, []);
  const specificity = (sel) => {
    const t = sel.replace(/::?[\w-]+\([^)]*\)/g, (x) => x.startsWith("::") ? " e" : " .c").replace(/::[\w-]+/g, " e");
    return [(t.match(/#[\w-]+/g) ?? []).length, (t.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length, (t.replace(/[.#:][\w-]+|\[[^\]]*\]/g, "").match(/(^|[\s>+~])[a-zA-Z][\w-]*/g) ?? []).length];
  };
  const cmpSpec = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const classSet = (sel) => new Set([...sel.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]));
  const SHORTHAND = {
    font: ["font-size", "font-family", "font-weight", "font-style", "line-height"],
    background: ["background-color", "background-image"],
    border: ["border-color", "border-width", "border-style"],
    padding: ["padding-top", "padding-right", "padding-bottom", "padding-left", "padding-inline", "padding-block"],
    margin: ["margin-top", "margin-right", "margin-bottom", "margin-left", "margin-inline", "margin-block"]
  };
  const propSet = (body2) => new Set(body2.split(";").map((d) => d.slice(0, d.indexOf(":")).trim()).filter(Boolean).flatMap((p) => [p, ...SHORTHAND[p] ?? []]));
  const classlessKey = (sel) => !/\.[A-Za-z_][\w-]*[^\s>+~]*$/.test(sel.trim()) && /\[[^\]]+\][^\s>+~]*$/.test(sel.trim());
  const elemsOf = new Map;
  const markupOf = new Map;
  for (const d of v6s) {
    const els = htmlsOf(d).flatMap((h) => [...h.matchAll(/\sclass="([^"]*)"/g)].map((m) => new Set(m[1].split(/\s+/).filter(Boolean))));
    elemsOf.set(d.component, els);
    markupOf.set(d.component, new Set(els.flatMap((e) => [...e])));
  }
  const stripFns = (sel) => {
    let s2 = sel, prev = "";
    while (s2 !== prev) {
      prev = s2;
      s2 = s2.replace(/::?[\w-]+\([^()]*\)/g, "");
    }
    return s2;
  };
  const required = (sel) => [...stripFns(sel).matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]);
  const subjectOf = (sel) => {
    const parts = stripFns(sel).trim().split(/\s*[\s>+~]\s*/);
    return [...parts[parts.length - 1].matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]);
  };
  const sameElementIn = (comp, a, b) => {
    const mk = markupOf.get(comp);
    if (![...required(a), ...required(b)].every((c) => mk.has(c)))
      return false;
    const sa = subjectOf(a), sb = subjectOf(b);
    if (!sa.length || !sb.length)
      return [...classSet(a)].some((c) => classSet(b).has(c)) || classlessKey(a) || classlessKey(b);
    return elemsOf.get(comp).some((e) => sa.every((c) => e.has(c)) && sb.every((c) => e.has(c)));
  };
  const sameElementAnywhere = (a, b) => [...markupOf.keys()].some((comp) => sameElementIn(comp, a, b));
  const overlap = (a, b) => {
    const pa = propSet(a.body);
    return [...propSet(b.body)].some((p) => pa.has(p));
  };
  const raised = [];
  const copies = new Map;
  for (const [i, r] of v6Rules.entries()) {
    if (ownerOf(r))
      continue;
    const spec = specificity(r.selector);
    const lostTo = v6Rules.slice(0, i).filter((o) => ownerOf(o) && cmpSpec(specificity(o.selector), spec) === 0 && overlap(o, r) && sameElementIn(ownerOf(o), o.selector, r.selector));
    if (!lostTo.length)
      continue;
    const last = classlessKey(r.selector) ? undefined : [...r.selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].pop();
    const up = [spec[0], spec[1] + 1, spec[2]];
    const overturns = (t, j) => {
      if (j === i || !overlap(t, r))
        return false;
      const st = specificity(t.selector);
      const wonBefore = cmpSpec(st, spec) > 0 || cmpSpec(st, spec) === 0 && j > i;
      return wonBefore && cmpSpec(st, up) <= 0 && sameElementAnywhere(t.selector, r.selector);
    };
    if (last && !v6Rules.some(overturns)) {
      const at = last.index + last[0].length;
      raised.push(r.selector);
      r.selector = `${r.selector.slice(0, at)}.${last[1]}${r.selector.slice(at)}`;
      continue;
    }
    for (const o of lostTo) {
      const owner = ownerOf(o);
      if (!copies.get(owner)?.includes(r))
        copies.set(owner, [...copies.get(owner) ?? [], r]);
    }
  }
  const scopeCopy = (sel, root) => {
    const pe = /(::[\w-]+(?:\([^)]*\))?)$/.exec(sel.trim());
    const body2 = pe ? sel.trim().slice(0, pe.index) : sel.trim();
    return `:is(${body2}):where(.${root}, .${root} *)${pe ? pe[1] : ""}`;
  };
  const baseRules = join2(v6Rules.filter((r) => !ownerOf(r))).map(toRule);
  write("styles/base.json", { $schema: "octo-styles/1", rules: [...baseRules, ...extraRules], ...keyframes.length ? { keyframes } : {} });
  const baseProps = (classes) => new Set(baseRules.filter((r) => [...r.selector.matchAll(/\.([A-Za-z_][\w-]*)/g)].some((m) => classes.includes(m[1]))).flatMap((r) => r.declarations.map((d) => d.prop)));
  const decode2 = (s2) => s2.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
  function tokenize(html) {
    const out = [];
    const ATTR = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'=<`]+)))?/g;
    for (const m of html.matchAll(/<!--([\s\S]*?)-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"'=<`]+))?)*)\s*(\/?)>|([^<]+)|(<)/g)) {
      if (m[1] !== undefined) {
        out.push({ k: "comment", text: m[1] });
        continue;
      }
      m.splice(1, 1);
      if (m[6] !== undefined)
        throw new Error(`无法解析的 HTML：${html.slice(m.index, m.index + 60)}`);
      if (m[5] !== undefined)
        out.push({ k: "text", text: decode2(m[5]) });
      else if (m[1])
        out.push({ k: "close", tag: m[2] });
      else
        out.push({ k: "open", tag: m[2], attrs: [...m[3].matchAll(ATTR)].map((a) => {
          const v = a[2] ?? a[3] ?? a[4];
          return [a[1], v === undefined ? null : decode2(v)];
        }), self: !!m[4] });
    }
    return out;
  }
  const sig = (ts) => ts.map((t) => t.k === "open" ? `<${t.tag} ${t.attrs.map((a) => a[0]).join(" ")}>` : t.k === "close" ? `</${t.tag}>` : t.k === "comment" ? `<!--${t.text}-->` : "T").join("");
  function infer(combos2) {
    const groups = [];
    const bySig = new Map;
    for (const c of combos2) {
      const s2 = sig(c.toks);
      if (!bySig.has(s2))
        bySig.set(s2, []), groups.push(bySig.get(s2));
      bySig.get(s2).push(c);
    }
    const values = new Map(combos2.map((c) => [c, {}]));
    let n = 0;
    const slot = (kind) => `${kind}${++n}`;
    const parts = groups.map((g, gi) => {
      const flag = groups.length > 1 ? `shape${gi + 1}` : undefined;
      for (const c of combos2)
        if (flag)
          values.get(c)[flag] = g.includes(c);
      let tpl = "";
      g[0].toks.forEach((t, i) => {
        if (t.k === "close")
          return void (tpl += `</${t.tag}>`);
        if (t.k === "comment")
          return void (tpl += `<!--${t.text}-->`);
        if (t.k === "text") {
          const vs = g.map((c) => c.toks[i].text);
          if (vs.every((v) => v === vs[0]))
            return void (tpl += escapeHtml(vs[0]));
          const k = slot("text");
          g.forEach((c, j) => values.get(c)[k] = vs[j]);
          return void (tpl += `{{${k}}}`);
        }
        tpl += `<${t.tag}`;
        t.attrs.forEach(([name], ai) => {
          const vs = g.map((c) => c.toks[i].attrs[ai][1]);
          if (vs.every((v) => v === null))
            return void (tpl += ` ${name}`);
          if (vs.every((v) => v === vs[0]))
            return void (tpl += ` ${name}="${escapeHtml(vs[0])}"`);
          if (name === "class") {
            const lists = vs.map((v) => (v ?? "").split(/\s+/).filter(Boolean));
            const common = lists[0].filter((x) => lists.every((l) => l.includes(x)));
            const k2 = slot("cls");
            g.forEach((c, j) => values.get(c)[k2] = lists[j].filter((x) => !common.includes(x)).join(" "));
            return void (tpl += ` class="${[...common, `{{${k2}}}`].join(" ")}"`);
          }
          const k = slot(name === "style" ? "style" : "attr");
          g.forEach((c, j) => values.get(c)[k] = vs[j] ?? "");
          tpl += ` ${name}="{{${k}}}"`;
        });
        tpl += t.self ? "/>" : ">";
      });
      return flag ? `{{#${flag}}}${tpl}{{/${flag}}}` : tpl;
    });
    return { template: parts.join(""), values };
  }
  function factor2(combos2, values, axes, stateKey) {
    const keys = [...new Set(combos2.flatMap((c) => Object.keys(values.get(c))))].sort();
    const data = {};
    const axisData = Object.fromEntries(axes.map((a) => [a, {}]));
    const overrides = new Map;
    for (const k of keys) {
      const defined = combos2.filter((c) => values.get(c)[k] !== undefined);
      const v = (c) => values.get(c)[k];
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      if (defined.every((c) => same(v(c), v(defined[0])))) {
        data[k] = v(defined[0]);
        continue;
      }
      let best;
      for (const a of axes) {
        const map = new Map;
        for (const val of new Set(defined.map((c) => c.when[a]))) {
          const counts = new Map;
          for (const c of defined.filter((c2) => c2.when[a] === val))
            counts.set(JSON.stringify(v(c)), (counts.get(JSON.stringify(v(c))) ?? 0) + 1);
          map.set(val, JSON.parse([...counts].sort((x, y) => y[1] - x[1])[0][0]));
        }
        const hits = defined.filter((c) => same(map.get(c.when[a]), v(c))).length;
        if (!best || hits > best.hits || hits === best.hits && a === stateKey && false)
          best = { axis: a, map, hits };
      }
      for (const [val, x] of best.map)
        (axisData[best.axis][val] ??= {})[k] = x;
      for (const c of defined)
        if (!same(best.map.get(c.when[best.axis]), v(c)))
          overrides.set(c, { ...overrides.get(c) ?? {}, [k]: v(c) });
    }
    return { data, axisData, overrides };
  }
  const INTERACTION = { hover: "hover", pressed: "active", focus: "focus" };
  const TOGGLE_STATES = new Set(["hover", "disabled", "focus", "pressed"]);
  const mappings = existsSync12(path16.join(LEGACY, "data/pixso/mappings.json")) ? read(path16.join(LEGACY, "data/pixso/mappings.json")) : {};
  const categories = new Map;
  const exceptions = [];
  const docText = (x) => typeof x === "string" ? x : x.text ?? x.t ?? ([x.name ?? x.part, x.desc].filter(Boolean).join("：") || "");
  for (const [v, n] of droppedVars2)
    exceptions.push({ component: "基础样式", kind: "未定义的变量", detail: `源预览样式里 ${n} 处用了不存在的变量 --${v}，浏览器本就忽略这些声明；迁移时删去，显示不变` });
  if (tokenDupes.length)
    exceptions.push({ component: "基础样式", kind: "重复的 Token 定义", detail: `源预览样式在 :root 里重复定义了 ${tokenDupes.length} 个 Token，值以 Token 为准，没有放进基础样式` });
  const perComponent = {};
  const comboMap = {};
  const s = (v) => String(v);
  const DEFAULT_CATEGORY = "组件";
  const migrated = [];
  const partsOf = (ref) => {
    const xs = ref.split("/");
    return { en: xs.pop(), dir: xs.join("/") };
  };
  for (const d of v6s) {
    const { en, dir } = partsOf(d.component);
    const cat = dir || DEFAULT_CATEGORY;
    const { id, enName } = ID_OVERRIDE[en] ?? { id: kebab3(en), enName: en };
    const spec = read(path16.join(LEGACY, "data/components", dir, en, "spec.json"));
    const rootClass = v6Classes.has(id) || extraClasses.has(id) ? `${id}-box` : id;
    const props = (d.variants ?? []).map((v) => ({ key: v.key, label: v.label, values: v.options, default: s(d.default[v.key] ?? v.options[0].value) }));
    let states = { key: "state", label: "状态", default: "default", values: [{ value: "default", label: "默认" }] };
    let whenOf = (w) => Object.fromEntries(Object.entries(w).map(([k, v]) => [k, s(v)]));
    const waivers = [];
    if (d.states?.mode === "single" && !d.states.options.some((o) => o.value === "hover")) {
      const st = d.states;
      props.push({ key: st.key, label: st.label, values: st.options, default: s(d.default[st.key] ?? st.options[0].value) });
      states = { key: "interaction", label: "交互状态", default: "default", values: [{ value: "default", label: "默认" }] };
      whenOf = (w) => ({ ...Object.fromEntries(Object.entries(w).map(([k, v]) => [k, s(v)])), interaction: "default" });
    } else if (d.states?.mode === "single") {
      const st = d.states;
      states = { key: st.key, label: st.label, default: s(d.default[st.key] ?? st.options[0].value), values: st.options.map((o) => ({ ...o, ...INTERACTION[o.value] ? { interaction: INTERACTION[o.value] } : {} })) };
    } else if (d.states?.mode === "toggles") {
      const st = d.states;
      const inter = st.items.filter((i) => TOGGLE_STATES.has(i.key));
      for (const t of st.items.filter((i) => !TOGGLE_STATES.has(i.key)))
        props.push({ key: t.key, label: t.label, values: [{ value: "false", label: st.offLabel ?? "否" }, { value: "true", label: t.label }], default: s(d.default[t.key] ?? false) });
      states = { key: "state", label: "状态", default: "default", values: [{ value: "default", label: "默认" }, ...inter.map((i) => ({ value: i.key, label: i.label, ...INTERACTION[i.key] ? { interaction: INTERACTION[i.key] } : {} }))] };
      whenOf = (w) => {
        const on = inter.filter((i) => w[i.key] === true);
        if (on.length > 1)
          return;
        return { ...Object.fromEntries(props.map((p) => [p.key, s(w[p.key] ?? false)])), state: on[0]?.key ?? "default" };
      };
    }
    const LABEL = { default: "默认", hover: "悬停", disabled: "禁用" };
    const missing = states.values.length > 1 ? ["default", "hover", "disabled"].filter((x) => !states.values.some((o) => o.value === x)) : [];
    if (missing.length)
      waivers.push({ code: "PARADIGM_STATES", why: `源规范没有${missing.map((x) => LABEL[x]).join("、")}态，迁移不补造，待设计确认` });
    const axes = [...props.map((p) => p.key), states.key];
    const keyOf = (w) => axes.map((a) => `${a}=${w[a]}`).join("&");
    const addRoot = (html) => /^\s*<[a-zA-Z][\w-]*[^>]*\sclass="/.test(html) ? html.replace(/^(\s*<[a-zA-Z][\w-]*[^>]*?\sclass=")/, `$1${rootClass} `) : html.replace(/^(\s*<[a-zA-Z][\w-]*)/, `$1 class="${rootClass}"`);
    const raw2 = d.renders?.length ? d.renders.flatMap((x) => {
      const w0 = whenOf(x.when);
      const w = w0 && Object.fromEntries(axes.map((a) => [a, w0[a] ?? (a === states.key ? states.default : props.find((p) => p.key === a).default)]));
      if (!w) {
        exceptions.push({ component: en, kind: "组合未迁移", detail: `${JSON.stringify(x.when)}：同时打开两个交互状态，标准格式只有一个状态维度` });
        return [];
      }
      return [{ when: w, html: x.html, v6: x.html }];
    }) : [{ when: { [states.key]: "default" }, html: `<div class="pv-gallery">${d.html}</div>`, v6: `<div class="pv-gallery">${d.html}</div>` }];
    const multiRoot = raw2.some((x) => topLevelElements(x.html) !== 1);
    if (multiRoot)
      exceptions.push({ component: en, kind: "加外层", detail: "v6 预览有多个并列根元素，迁移时包一层 <div> 作为组件根" });
    const dropUndefined = (html) => html.replace(/\sclass="([^"]*)"/g, (_m, v) => {
      const keep = v.split(/\s+/).filter((c2) => !c2 || v6Classes.has(c2) || (dropped.add(c2), false));
      return ` class="${keep.join(" ")}"`;
    });
    const dropped = new Set;
    const combos2 = raw2.map((x) => ({ when: x.when, toks: tokenize(addRoot(dropUndefined(multiRoot ? `<div>${x.html.trim()}</div>` : x.html.trim()))) }));
    if (dropped.size)
      exceptions.push({ component: en, kind: "去掉无效类", detail: `${[...dropped].join("、")}：v6 样式里没有定义，删去不影响显示` });
    const mineCopies = new Set(copies.get(d.component) ?? []);
    const ownRules = join2([...v6Rules.filter((r) => ownerOf(r) === d.component), ...mineCopies].sort((a, b) => v6Rules.indexOf(a) - v6Rules.indexOf(b)).map((r) => mineCopies.has(r) ? { ...r, selector: scopeCopy(r.selector, rootClass), joinable: -1 - v6Rules.indexOf(r) } : r)).map(toRule);
    const rootDecls = [];
    const roots = combos2.map((c2) => c2.toks[0]);
    const rootStyles = roots.map((t) => t.attrs.find((a) => a[0] === "style")?.[1] ?? null);
    if (rootStyles[0] && rootStyles.every((x) => x === rootStyles[0])) {
      const rootClassesAll = [...new Set(roots.flatMap((t) => (t.attrs.find((a) => a[0] === "class")?.[1] ?? "").split(/\s+/)))];
      const fought = baseProps(rootClassesAll);
      const decls2 = tokenizeStyle(rootStyles[0]).split(";").map((x) => ({ prop: x.slice(0, x.indexOf(":")), value: x.slice(x.indexOf(":") + 1) }));
      if (!decls2.some((x) => fought.has(x.prop) || ownRules.some((r) => r.declarations.some((y) => y.prop === x.prop)))) {
        rootDecls.push(...decls2);
        for (const t of roots)
          t.attrs = t.attrs.filter((a) => a[0] !== "style");
      }
    }
    for (const c2 of combos2)
      for (const t of c2.toks)
        if (t.k === "open")
          t.attrs = t.attrs.map(([n, v]) => [n, n === "style" && v ? tokenizeStyle(v) : v]);
    const { template, values } = infer(combos2);
    const { data, axisData, overrides } = factor2(combos2, values, axes, states.key);
    const present = new Set(combos2.map((c2) => keyOf(c2.when)));
    const all = axes.reduce((acc, a) => acc.flatMap((w) => (a === states.key ? states.values : props.find((p) => p.key === a).values).map((v) => ({ ...w, [a]: v.value }))), [{}]);
    const v6Why = (w) => d.exclude?.find((e) => Object.entries(e.when).every(([k, v]) => (k in w) ? w[k] === s(v) : w[states.key] === (v === true ? k : w[states.key])))?.why;
    const exclude = all.filter((w) => !present.has(keyOf(w))).map((w) => ({ when: w, why: v6Why(w) ?? "v6 预览没有这个组合" }));
    const c = {
      $schema: "octo-component/1",
      uid: `cp_${id.replace(/-/g, "_")}`,
      id,
      name: spec.title ?? en,
      enName,
      category: cat,
      status: "stable",
      props,
      states,
      template,
      ...Object.keys(data).length ? { data } : {},
      propData: Object.fromEntries(props.map((p) => [p.key, Object.fromEntries(p.values.map((v) => [v.value, axisData[p.key]?.[v.value] ?? {}]))])),
      stateData: Object.fromEntries(states.values.map((v) => [v.value, axisData[states.key]?.[v.value] ?? {}])),
      ...overrides.size ? { overrides: [...overrides].map(([cb, x]) => ({ when: cb.when, data: x, why: "沿用 v6 预览：这个组合和按维度推出的值不同" })) } : {},
      ...exclude.length ? { exclude } : {},
      ...waivers.length ? { waivers } : {},
      styles: { mode: "rules", rules: [{ selector: `.${rootClass}`, declarations: rootDecls }, ...ownRules] },
      docs: {
        summary: spec.summary ?? "",
        parts: (spec.parts ?? []).map(docText),
        use: (spec.rules?.use ?? []).map(docText),
        dont: (spec.rules?.dont ?? []).map(docText)
      },
      ...mappings[d.component] ?? mappings[en] ? { design: { pixso: { ...(({ signature: _s, ...m }) => m)(mappings[d.component] ?? mappings[en]), ...IDENTITY[id] ? { identityClass: IDENTITY[id] } : {} } } } : {},
      meta: { src: spec.src, migratedFrom: "v6", ...d.note ? { v6Note: d.note } : {} }
    };
    const extracted = extractInlineStates(c, [...baseRules, ...extraRules]);
    for (const x of extracted.changed)
      exceptions.push({ component: en, kind: "交互状态改为状态类", detail: `「${x.label}」原来只改行内样式（${x.props.join("、")}），改为 ${x.selector} 上的状态类，页面上鼠标操作时真实生效；预览外观不变` });
    for (const x of extracted.skipped)
      exceptions.push({ component: en, kind: "交互行为", detail: `「${x.label}」${x.why}` });
    write(`components/${cat}/${id}/component.json`, extracted.component);
    migrated.push({ c: extracted.component, rootClass });
    categories.set(cat, [...categories.get(cat) ?? [], id]);
    comboMap[id] = raw2.map((x) => ({ key: keyOf(x.when), when: x.when, v6: x.v6 }));
    perComponent[id] = { combos: combos2.length, shapes: (template.match(/\{\{#shape\d+\}\}/g) ?? []).length || 1, overrides: overrides.size, exclude: exclude.length, ownRules: ownRules.length, rootStyleMoved: rootDecls.length > 0 };
    if (exclude.some((e) => e.why === "v6 预览没有这个组合"))
      exceptions.push({ component: en, kind: "组合排除", detail: `${exclude.length} 个组合 v6 没有预览，已列入 exclude` });
  }
  const v6Index = read(path16.join(LEGACY, "data/components/index.json"));
  const order = v6Index.groups ?? [];
  const itemOrder = v6Index.items.map((p) => partsOf(p.replace(/\/spec\.json$/, "")).en);
  const idOf = (en) => ID_OVERRIDE[en]?.id ?? kebab3(en);
  const index = {
    $schema: "octo-index/1",
    categories: [...categories].map(([cat, items]) => ({ id: cat, label: cat, order: order.indexOf(cat) + 1 || 99, items: items.sort((a, b) => itemOrder.map(idOf).indexOf(a) - itemOrder.map(idOf).indexOf(b)) })).sort((a, b) => a.order - b.order)
  };
  write("components/index.json", index);
  const VOID2 = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
  function tree(html) {
    const root = { tag: "#root", attrs: [], children: [] };
    const stack = [root];
    for (const t of tokenize(html)) {
      const top = stack[stack.length - 1];
      if (t.k === "text")
        top.children.push({ text: t.text });
      else if (t.k === "comment")
        top.children.push({ comment: t.text });
      else if (t.k === "open") {
        const el = { tag: t.tag, attrs: t.attrs, children: [] };
        top.children.push(el);
        if (!t.self && !VOID2.has(t.tag))
          stack.push(el);
      } else {
        while (stack.length > 1 && stack.pop().tag !== t.tag)
          ;
      }
    }
    return root.children;
  }
  const isEl2 = (n) => ("tag" in n);
  const cls2 = (el) => (el.attrs.find((a) => a[0] === "class")?.[1] ?? "").split(/\s+/).filter(Boolean);
  const serialize = (n) => ("comment" in n) ? `<!--${n.comment}-->` : ("text" in n) ? escapeHtml(n.text) : `<${n.tag}${n.attrs.map(([k, v]) => v === null ? ` ${k}` : ` ${k}="${escapeHtml(v)}"`).join("")}>${VOID2.has(n.tag) ? "" : `${n.children.map(serialize).join("")}</${n.tag}>`}`;
  function clean(n) {
    if (!isEl2(n))
      return n;
    const attrs = n.attrs.filter(([k]) => !k.startsWith("data-")).map(([k, v]) => k === "class" && v ? [k, unprefix(` ${v}`).trim().replace(/\s+/g, " ")] : k === "style" && v ? [k, tokenizeStyle(v)] : [k, v]);
    return { ...n, attrs, children: n.children.map(clean) };
  }
  const contains = (n, pred) => isEl2(n) && (pred(n) || n.children.some((c) => contains(c, pred)));
  const patternIds = [];
  const patternsDir = path16.join(LEGACY, "_agent/patterns");
  const norm = (h) => h.replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
  const words = (h) => [...h.matchAll(/\sclass="([^"]*)"/g)].map((m) => m[1].split(/\s+/).filter(Boolean)).filter((x) => x.length);
  const distance = (sk, combo) => sk.reduce((sum, e) => {
    const same = combo.filter((c) => c[0] === e[0]);
    if (!same.length)
      return sum + 1;
    return sum + Math.min(...same.map((c) => {
      const u = new Set([...e, ...c]);
      return [...u].filter((k) => !e.includes(k) || !c.includes(k)).length / u.size;
    }));
  }, 0);
  const signatures = migrated.flatMap(({ c, rootClass }) => {
    if (c.styles.mode === "vendored")
      return [];
    const owned = new Set(c.styles.rules.map((r) => /^\.([A-Za-z_][\w-]*)/.exec(r.selector.trim())?.[1]).filter((x) => !!x && x !== rootClass && !x.startsWith("pv-")));
    let rendered;
    try {
      rendered = renderCombos(c, { attrs: false });
    } catch {
      return [];
    }
    return rendered.flatMap((x) => {
      let el = tree(x.html).find(isEl2);
      const frameOnly = (e) => cls2(e).every((k) => k === rootClass || k.startsWith("pv-"));
      while (el && frameOnly(el) && el.children.filter(isEl2).length === 1 && !el.children.some((n) => ("text" in n) && n.text.trim()))
        el = el.children.find(isEl2);
      if (!el)
        return [];
      const sig2 = cls2(el).filter((k) => owned.has(k));
      if (!sig2.length)
        return [];
      const core = { ...el, attrs: el.attrs.map(([k, v]) => [k, k === "class" && v ? v.split(/\s+/).filter((z) => z !== rootClass).join(" ") : v]) };
      const html = serialize(core);
      const label = Object.entries(x.when).map(([k, v]) => {
        const ax = k === c.states.key ? c.states.values : c.props.find((p) => p.key === k)?.values;
        return ax?.find((o) => o.value === v)?.label ?? v;
      }).join(" · ");
      const st = c.states.values.find((v) => v.value === x.when[c.states.key]);
      const isDefault = c.props.every((p) => x.when[p.key] === p.default) && x.when[c.states.key] === c.states.default;
      return [{ c, when: x.when, label, sig: sig2, norm: norm(html), words: words(html), interactive: !!st?.interaction, isDefault }];
    });
  });
  const better = (a, b) => {
    const k = a.findIndex((v, i) => v !== b[i]);
    return k >= 0 && a[k] > b[k];
  };
  const instanceCache = new Map;
  const instanceOf = (e) => {
    if (instanceCache.has(e))
      return instanceCache.get(e);
    const mine = new Set(cls2(e));
    const cands = signatures.filter((s2) => s2.sig.every((k) => mine.has(k)));
    let best;
    if (cands.length) {
      const html = serialize(e), n0 = norm(html), w0 = words(html);
      for (const s2 of cands) {
        const exact = s2.norm === n0;
        const key = [exact ? 1 : 0, s2.interactive ? 0 : 1, -distance(w0, s2.words), s2.isDefault ? 1 : 0, s2.sig.length];
        if (!best || better(key, best.key))
          best = { c: s2.c, when: s2.when, label: s2.label, exact, key };
      }
    }
    const r = best && { c: best.c, when: best.when, label: best.label, exact: best.exact };
    instanceCache.set(e, r);
    return r;
  };
  const componentNodes = [];
  for (const pid of existsSync12(patternsDir) ? readdirSync10(patternsDir).filter((x) => existsSync12(path16.join(patternsDir, x, "template.html"))).sort() : []) {
    const html = readFileSync13(path16.join(patternsDir, pid, "template.html"), "utf8");
    const body2 = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)[1];
    const isMain = (e) => cls2(e)[0] === "main";
    const used = new Set;
    const regionName = (e) => {
      let n = (cls2(e)[0] ?? e.tag).replace(/[^a-z0-9-]/g, "") || "region";
      while (used.has(n))
        n += "-2";
      used.add(n);
      return n;
    };
    const lost = [];
    componentNodes.length = 0;
    const toRegion = (n) => {
      const extra = n.attrs.filter(([k]) => k !== "class").map(([k]) => k);
      if (extra.length)
        lost.push(`${n.tag}.${cls2(n).join(".")}: ${extra.join(",")}`);
      return { region: regionName(n), tag: n.tag, ...cls2(n).length ? { class: cls2(n).join(" ") } : {}, children: n.children.map(toNode).filter((x) => !!x) };
    };
    const toNode = (n) => {
      if ("text" in n)
        return n.text.trim() ? { html: escapeHtml(n.text.trim()) } : undefined;
      if ("comment" in n)
        return { html: `<!--${n.comment}-->` };
      if (contains(n, isMain))
        return toRegion(n);
      const hit = instanceOf(n);
      if (hit) {
        componentNodes.push({ at: `${n.tag}.${cls2(n).join(".")}`, component: hit.c.name, combo: hit.label, exact: hit.exact });
        const st = hit.c.states.key;
        const props = Object.fromEntries(Object.entries(hit.when).filter(([k]) => k !== st));
        return { component: hit.c.id, ...Object.keys(props).length ? { props } : {}, ...hit.when[st] !== hit.c.states.default ? { state: hit.when[st] } : {} };
      }
      if (n.children.some((c) => contains(c, (e) => !!instanceOf(e))))
        return toRegion(n);
      return { html: serialize(n) };
    };
    const tops = tree(body2).map(clean).filter((n) => !(("text" in n) && !n.text.trim()));
    if (tops.length !== 1 || !isEl2(tops[0]))
      throw new Error(`${pid}: 骨架 body 里应恰好一个根元素`);
    const layout = toNode(tops[0]);
    const readme = readFileSync13(path16.join(patternsDir, pid, "README.md"), "utf8");
    const sectionItems = (title) => {
      const m = new RegExp(`^## ${title.source}[^\\n]*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m").exec(readme);
      return m ? [...m[1].matchAll(/^(?:\d+\.|-)\s+(.+)$/gm)].map((x) => x[1].trim()) : [];
    };
    const summary = /^适用：(.+)$/m.exec(readme)?.[1].trim() ?? "";
    const pattern = {
      $schema: "octo-pattern/1",
      uid: `pt_${createHash5("sha1").update(pid).digest("hex").slice(0, 8)}`,
      id: pid,
      name: (/^# (.+)$/m.exec(readme)?.[1] ?? pid).replace(/\s*\*（推断）\*\s*/, "").replace(/骨架$/, "").trim(),
      category: "页面",
      status: "stable",
      layout,
      contentArea: "main",
      docs: { summary, useWhen: summary ? [summary] : [], structure: sectionItems(/结构/), rules: sectionItems(/规则/) },
      preview: { width: 1440 },
      meta: { migratedFrom: "v6 Agent 包骨架", ...lost.length ? { droppedRegionAttributes: lost } : {}, ...componentNodes.length ? { componentNodes: [...componentNodes] } : {} }
    };
    const approx = componentNodes.filter((x) => !x.exact);
    if (componentNodes.length)
      exceptions.push({ component: `骨架 ${pid}`, kind: "改为组件节点", detail: `${componentNodes.length} 处组件写法改为引用组件（${[...new Set(componentNodes.map((x) => x.component))].join("、")}）${approx.length ? `；其中 ${approx.length} 处骨架里的写法和组件预览不完全一样，用了最接近的组合，显示的是组件预览里的内容：${approx.map((x) => `${x.at} → ${x.component}「${x.combo}」`).join("；")}` : ""}` });
    write(`patterns/页面/${pid}/pattern.json`, pattern);
    patternIds.push(pid);
  }
  const pOrder = ["list-page", "form-page"];
  if (patternIds.length)
    write("patterns/index.json", { $schema: "octo-index/1", categories: [{ id: "页面", label: "页面", order: 1, items: patternIds.sort((a, b) => (pOrder.indexOf(a) + 99) % 100 - (pOrder.indexOf(b) + 99) % 100) }] });
  report.patterns = patternIds;
  tokensDoc.groups = tokensDoc.groups.filter((g) => Object.values(tokens).some((t) => t.group === g.id));
  write("tokens.json", tokensDoc);
  if (protoReport.tokens?.derived?.length)
    exceptions.push({ component: "Token", kind: "补全 Token", detail: `源规范给了值但没给 Token 名，迁移时生成：${protoReport.tokens.derived.join("、")}` });
  if (protoReport.tokens?.unmapped?.length)
    exceptions.push({ component: "Token", kind: "未迁移", detail: `${protoReport.tokens.unmapped.join("、")}：标准格式里放不进去，没有迁移` });
  for (const [owner, rs] of copies)
    exceptions.push({ component: partsOf(owner).en, kind: "复制公共规则", detail: `${rs.map((r) => r.selector).join("、")}：源样式里排在本组件规则后面、会覆盖它；挪进基础样式后顺序变了，在组件样式里按原顺序复制一份，保持原来的覆盖关系` });
  if (raised.length)
    exceptions.push({ component: "基础样式", kind: "提高权重", detail: `${raised.join("、")}：挪进基础样式后排在组件样式前面，重复一个自身类名提高权重，保持原来的覆盖关系` });
  if (previewOnlyDropped)
    exceptions.push({ component: "基础样式", kind: "去掉预览专用规则", detail: `${previewOnlyDropped} 条选择器依赖预览专用属性 data-pv-*（预览格定格悬停 / 聚焦 / 按下用），页面上不会生效；原来的 :hover 等规则保留` });
  if (atRulesDropped.length)
    exceptions.push({ component: "基础样式", kind: "未迁移", detail: `${atRulesDropped.join("、")}：标准格式暂不支持，未迁移` });
  if (!(v6Index.groups ?? []).length && categories.has(DEFAULT_CATEGORY))
    exceptions.push({ component: "全部", kind: "统一分类", detail: `源规范没有组件分类，组件归入「${DEFAULT_CATEGORY}」` });
  Object.assign(report, { components: v6s.length, baseRules: baseRules.length, keyframes: keyframes.map((k) => k.name), literalsKept, tokensAdded: [], perComponent, exceptions });
  write("../migrate-report.json", report);
  write("../v6-baseline.json", comboMap);
  return report;
}

// src/cli/ds-kit.ts
import { mkdtempSync as mkdtempSync6, rmSync as rmSync9 } from "fs";
import os7 from "os";
import path22 from "path";
import { readFileSync as readText } from "fs";
var [cmd, ...args] = process.argv.slice(2);
var usage = `ds-kit ${KIT_VERSION}
  ds-kit validate <source dir> [--render] [--json]   \u6821\u9A8C\u6765\u6E90\u76EE\u5F55\uFF1B--render \u52A0\u505A\u6D4F\u89C8\u5668\u6E32\u67D3\u68C0\u67E5\uFF1B\u6709\u9519\u8BEF\u65F6\u9000\u51FA\u7801\u4E3A 1
  ds-kit build <source dir> <out dir> [--version 1.0.0] [--only id,id]
                                           \u6784\u5EFA site/ + agent/\uFF1B\u5148\u6821\u9A8C\uFF0C\u6709\u9519\u8BEF\u4E0D\u6784\u5EFA\uFF1B\u53EA\u91CD\u5199\u5185\u5BB9\u53D8\u4E86\u7684\u6587\u4EF6\uFF1B--only \u53EA\u91CD\u5EFA\u8FD9\u4E9B\u7EC4\u4EF6 / Pattern \u7684\u5355\u9879\u6587\u4EF6
  ds-kit store status   <store> [id]                         \u4ED3\u5E93\u76EE\u5F55 / \u4E00\u4E2A\u8BBE\u8BA1\u7CFB\u7EDF\u7684\u72B6\u6001
  ds-kit store import   <store> <id> <source dir> [--confirm]  \uFF08\u540E\u53F0\u89D2\u8272\uFF09\u6574\u4F53\u5BFC\u5165\u6765\u6E90
  ds-kit store get      <store> <id> <kind> [key]            \u8BFB\u6765\u6E90\uFF08kind\uFF1Asystem tokens styles component pattern guide index\uFF09
  ds-kit store put      <store> <id> <kind> [key] --file <json|md> --rev <\u4FEE\u8BA2\u53F7> [--summary \u8BF4\u660E]
  ds-kit store preview  <store> <id> [--only a,b]            \u8BD5\u6784\u5EFA\u5230 preview/
  ds-kit store publish  <store> <id> --note <\u8BF4\u660E> [--version x.y.z] [--allow-unchanged]\uFF08\u8349\u7A3F\u6CA1\u53D8\u4E5F\u91CD\u65B0\u6784\u5EFA\u53D1\u5E03\uFF09
  ds-kit store rollback <store> <id> <releaseId>
  ds-kit store resolve  <store> <session> <system>           \u4F1A\u8BDD\u4F7F\u7528\u7684\u7248\u672C\uFF08\u9996\u6B21\u8C03\u7528\u65F6\u7ED1\u5B9A\uFF09
  ds-kit store upgrade  <store> <session> <system>
  ds-kit store import-package <store> <\u5305\u6587\u4EF6\u5939\u6216 zip> [--confirm]   \uFF08\u540E\u53F0\u89D2\u8272\uFF09\u6309\u7B2C 10 \u8282\u68C0\u67E5\u540E\u5BFC\u5165
  ds-kit store pending  <store> <id>                         \u5217\u51FA\u5F85\u786E\u8BA4\u7684\u4FEE\u6539\uFF08Agent \u63D0\u4EA4\u7684\u63D0\u6848\uFF09
  ds-kit store diff     <store> <id> <\u63D0\u6848\u7F16\u53F7>              \u770B\u4E00\u9879\u63D0\u6848\u6539\u524D / \u6539\u540E\u7684\u5B57\u6BB5\u5DEE\u5F02
  ds-kit store accept   <store> <id> <\u63D0\u6848\u7F16\u53F7>              \u63A5\u53D7\uFF1A\u518D\u6821\u9A8C\u4E00\u6B21\u540E\u5199\u5165\u8349\u7A3F\uFF08\u63D0\u4EA4\u540E\u88AB\u522B\u4EBA\u6539\u8FC7\u65F6\u62D2\u7EDD\uFF09
  ds-kit store reject   <store> <id> <\u63D0\u6848\u7F16\u53F7>              \u62D2\u7EDD\uFF1A\u4E22\u6389\u8FD9\u4E00\u9879\uFF0C\u8349\u7A3F\u4E0D\u53D8
  ds-kit serve --store <dir> --role octo|admin [--port N] [--token T] [--by \u540D\u5B57]   \u542F\u52A8\u672C\u5730\u670D\u52A1\uFF0C\u8F93\u51FA { url, token }
  ds-kit migrate-v6 <v6 \u5DE5\u4F5C\u76EE\u5F55> <\u8F93\u51FA source> [--proto <\u539F\u578B source>]   v6 \u4EA7\u7269 \u2192 \u6807\u51C6\u6765\u6E90
  ds-kit pack <source> <\u8F93\u51FA .dsimport> --spec <\u6E90\u89C4\u8303\u540D> [--spec-version v] [--via \u65B9\u5F0F] [--converter \u540D\u79F0] [--converter-version v] [--trace \u76EE\u5F55]
  ds-kit export-v6 <v6 \u5DE5\u4F5C\u76EE\u5F55> <\u8F93\u51FA .dsimport> --spec <\u6E90\u89C4\u8303\u540D> [...pack \u7684\u53C2\u6570] [--proto \u76EE\u5F55]   = migrate-v6 + pack\uFF08\u8F6C\u5316 Skill \u7B2C 8 \u9636\u6BB5\uFF09
  ds-kit check-package <\u5305\u6587\u4EF6\u5939\u6216 zip>                     \u53EA\u505A\u540E\u53F0\u7684\u5BFC\u5165\u68C0\u67E5\uFF0C\u4E0D\u5199\u5165
  ds-kit check-frame <\u9884\u89C8 html \u6216\u76EE\u5F55...>                  \u9884\u89C8\u683C\u5951\u7EA6\u68C0\u67E5\uFF08\u6846\u67B6\u9694\u79BB\u3001\u53EA\u5217\u6709\u7EC4\u5408\u7684\u53D6\u503C\u3001\u5207\u6362\u6709\u53CD\u5E94\u3001\u767D\u5E95\uFF1B\u9700\u8981 Playwright\uFF09
  ds-kit compare-v6 <v6 \u5DE5\u4F5C\u76EE\u5F55> <\u8FC1\u79FB\u51FA\u7684 source> <\u62A5\u544A\u76EE\u5F55>   \u6BCF\u4E2A\u7EC4\u5408\u548C v6 \u9884\u89C8\u9010\u50CF\u7D20\u5BF9\u6BD4\uFF08\u9700\u8981 Playwright\uFF09
  ds-kit mcp --store <dir> [--tools read|admin] [--by \u540D\u5B57]   Agent \u7528\u7684\u8BBE\u8BA1\u7CFB\u7EDF\u5DE5\u5177\uFF08MCP\uFF0Cstdio\uFF09
  ds-kit tidy-templates <source> [--write] [--only a,b]   \u628A\u300C\u591A\u5F62\u6001\u300D\u7EC4\u4EF6\u6A21\u677F\u6574\u7406\u6210\u4E00\u4E2A\u7ED3\u6784\uFF08\u6BCF\u4E2A\u7EC4\u5408\u6E32\u67D3\u7ED3\u679C\u4E0D\u53D8\u624D\u91C7\u7528\uFF09`;
if (cmd === "validate" && args[0]) {
  const r = validateSource(args[0]);
  if (args.includes("--render") && r.ok) {
    const src = loadSource(args[0]);
    for (const i of await renderChecks(src, src.components.map((c) => c.data)))
      (i.level === "error" ? r.errors : r.warnings).push(i);
    r.ok = r.errors.length === 0;
  }
  if (args.includes("--json"))
    console.log(JSON.stringify(r, null, 2));
  else {
    for (const i of [...r.errors, ...r.warnings])
      console.log(`${i.level === "error" ? "\u2717" : "!"} ${i.code}  ${i.file}${i.path ? " " + i.path : ""}
    ${i.message}${i.hint ? `
    \u2192 ` + i.hint : ""}`);
    console.log(`${r.ok ? "\u901A\u8FC7" : "\u4E0D\u901A\u8FC7"}\uFF1A\u9519\u8BEF ${r.errors.length} \u4E2A\uFF0C\u63D0\u9192 ${r.warnings.length} \u4E2A`);
  }
  process.exit(r.ok ? 0 : 1);
}
if (cmd === "build" && args[0] && args[1]) {
  const opt = (k) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const r = validateSource(args[0]);
  if (!r.ok) {
    for (const i of r.errors)
      console.log(`\u2717 ${i.code}  ${i.file}${i.path ? " " + i.path : ""}
    ${i.message}`);
    console.log(`\u6821\u9A8C\u4E0D\u901A\u8FC7\uFF08\u9519\u8BEF ${r.errors.length} \u4E2A\uFF09\uFF0C\u6CA1\u6709\u6784\u5EFA`);
    process.exit(1);
  }
  const only = opt("--only")?.split(",").filter(Boolean);
  const t = performance.now();
  const b = build(loadSource(args[0]), { version: opt("--version") ?? "0.0.0", only });
  const w = writeTree(args[1], b.files, { prune: !only });
  console.log(`\u6784\u5EFA\u5B8C\u6210 ${Math.round(performance.now() - t)}ms\uFF1A${b.stats.files} \u4E2A\u6587\u4EF6\uFF08\u5199\u5165 ${w.written.length}\uFF0C\u672A\u53D8 ${w.unchanged}\uFF0C\u5220\u9664 ${w.removed.length}\uFF09`);
  console.log(`\u7EC4\u4EF6 ${b.stats.components}\u3001\u7EC4\u5408 ${b.stats.combos}\u3001Pattern ${b.stats.patterns}\u3001Token ${b.stats.tokens}\u3001\u5DF2\u5173\u8054 Pixso ${b.stats.pixsoLinked}\uFF1B\u5185\u5BB9\u54C8\u5E0C ${buildHash(b.files)}`);
  process.exit(0);
}
if (cmd === "mcp") {
  const opt = (k) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const { serveMcp: serveMcp2 } = await Promise.resolve().then(() => (init_server(), exports_server));
  await serveMcp2(opt("--store"), { tools: opt("--tools") === "admin" ? "admin" : "read", by: opt("--by") });
  process.exit(0);
}
if (cmd === "tidy-templates" && args[0]) {
  const { unifyComponent: unifyComponent2 } = await Promise.resolve().then(() => (init_unify2(), exports_unify));
  const { writeFileSync: writeFileSync12 } = await import("fs");
  const only = args.includes("--only") ? args[args.indexOf("--only") + 1].split(",") : undefined;
  const src = loadSource(args[0]);
  let changed = 0, failed = 0;
  for (const { file, data: c } of src.components) {
    if (!/\{\{#shape\d+\}\}/.test(c.template) || only && !only.includes(c.id))
      continue;
    const r = unifyComponent2(c);
    if (!r.ok) {
      failed++;
      console.log(`  \u2717 ${c.id}\uFF1A${r.mismatches.length} \u4E2A\u7EC4\u5408\u6E32\u67D3\u7ED3\u679C\u4F1A\u53D8\uFF0C\u4FDD\u6301\u539F\u6837\uFF08${r.mismatches.slice(0, 3).join("\u3001")}\uFF09`);
      continue;
    }
    changed++;
    console.log(`  \u2713 ${c.id}\uFF1A${r.before} \u4E2A\u5F62\u6001 \u2192 \u4E00\u4E2A\u7ED3\u6784\uFF0C\u6A21\u677F ${c.template.length} \u2192 ${r.component.template.length} \u5B57\u7B26`);
    if (args.includes("--write"))
      writeFileSync12(path22.join(args[0], file), JSON.stringify(r.component, null, 2) + `
`);
  }
  const after = loadSource(args[0]).components.filter((x) => /\{\{#shape\d+\}\}/.test(x.data.template)).length;
  console.log(`\u6574\u7406 ${changed} \u4E2A\uFF0C\u4FDD\u6301\u539F\u6837 ${failed} \u4E2A\uFF1B${args.includes("--write") ? `\u5199\u5165\u540E\u4ECD\u6709\u591A\u5F62\u6001\u7684\u7EC4\u4EF6 ${after} \u4E2A` : "\uFF08\u8BD5\u8FD0\u884C\uFF0C\u52A0 --write \u5199\u5165\uFF09"}`);
  if (args.includes("--write")) {
    const v = validateSource(args[0]);
    console.log(v.ok ? "\u6821\u9A8C\u901A\u8FC7" : `\u6821\u9A8C\u6709 ${v.errors.length} \u4E2A\u9519\u8BEF`);
    process.exit(v.ok ? 0 : 1);
  }
  process.exit(0);
}
if (cmd === "check-frame") {
  const { checkFrames: checkFrames3 } = await Promise.resolve().then(() => (init_frameCheck2(), exports_frameCheck));
  const r = await checkFrames3(args.filter((a) => !a.startsWith("--")));
  if (!r) {
    console.log("\u6CA1\u6709\u53EF\u7528\u7684\u65E0\u5934\u6D4F\u89C8\u5668\uFF08Playwright\uFF09\uFF0C\u9884\u89C8\u683C\u5951\u7EA6\u672A\u68C0\u67E5");
    process.exit(0);
  }
  for (const i of r.issues)
    console.log(`\u2717 ${i.rule} ${path22.basename(i.file)}
    ${i.message}`);
  console.log(`\u9884\u89C8\u683C\u5951\u7EA6\uFF1A\u68C0\u67E5 ${r.checked} \u4E2A\u9884\u89C8\u9875\uFF0C${r.issues.length ? `\u4E0D\u901A\u8FC7 ${r.issues.length} \u6761` : "\u5168\u90E8\u901A\u8FC7"}`);
  process.exit(r.issues.length ? 1 : 0);
}
if (cmd === "compare-v6") {
  const [legacy, source, report2] = args.filter((a) => !a.startsWith("--"));
  const { compareV6: compareV62 } = await Promise.resolve().then(() => (init_compare(), exports_compare));
  const { isStorybookWorkDir: isStorybookWorkDir3 } = await Promise.resolve().then(() => (init_storybook(), exports_storybook));
  const { compareStorybook: compareStorybook2 } = await Promise.resolve().then(() => (init_compareStorybook(), exports_compareStorybook));
  const r = isStorybookWorkDir3(legacy) ? await compareStorybook2(legacy, source, report2) : await compareV62(legacy, source, path22.join(source, "../v6-baseline.json"), report2);
  if (!r) {
    console.log("\u6CA1\u6709\u53EF\u7528\u7684\u65E0\u5934\u6D4F\u89C8\u5668\uFF08Playwright\uFF09\uFF0C\u672A\u505A\u50CF\u7D20\u5BF9\u6BD4");
    process.exit(0);
  }
  console.log(`\u7EC4\u4EF6 ${r.components}\uFF0C\u7EC4\u5408 ${r.combos}\uFF0C\u9010\u50CF\u7D20\u4E00\u81F4 ${r.same}`);
  for (const b of r.bad)
    console.log(`  \u2717 ${b.id} ${b.key} ${b.status}${b.diff ? ` ${b.diff}px` : ""}`);
  process.exit(r.bad.length ? 1 : 0);
}
if (cmd === "migrate-v6" || cmd === "pack" || cmd === "export-v6" || cmd === "check-package") {
  const opt = (k) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
  const packOpts = (report2) => ({
    converter: { name: opt("--converter") ?? "\u89C4\u8303\u8F6C\u5316 Skill", version: opt("--converter-version") ?? "7.0.0" },
    sourceSpec: { name: opt("--spec") ?? "\u672A\u586B\u5199", ...opt("--spec-version") ? { version: opt("--spec-version") } : {}, via: opt("--via") ?? "\u89C4\u8303 Skill \u5305" },
    ...opt("--trace") ? { trace: opt("--trace") } : {},
    ...report2 ? { migrateReport: report2 } : {}
  });
  if (cmd === "check-package") {
    const { dir, cleanup } = openPackage2(pos[0]);
    try {
      const c = checkPackage2(dir);
      for (const i of c.rejected)
        console.log(`\u2717 ${i.code}  ${i.file}${i.path ? " " + i.path : ""}
    ${i.message}`);
      const v = c.validation;
      const rendered = c.ok ? await renderChecks(loadSource(path22.join(dir, "source")), loadSource(path22.join(dir, "source")).components.map((x) => x.data)) : [];
      for (const i of rendered)
        console.log(`${i.level === "error" ? "!" : "\xB7"} ${i.code}  ${i.file}${i.path ? " " + i.path : ""}
    ${i.message}`);
      const errs = (v?.errors.length ?? 0) + rendered.filter((i) => i.level === "error").length;
      const warns = (v?.warnings.length ?? 0) + rendered.filter((i) => i.level !== "error").length;
      console.log(c.ok ? `\u53EF\u4EE5\u5BFC\u5165\uFF1A${c.manifest.system.name}\uFF0C${c.manifest.components.length} \u4E2A\u7EC4\u4EF6\uFF1B\u5F85\u4FEE\u590D ${errs} \u4E2A\uFF0C\u63D0\u9192 ${warns} \u4E2A${rendered.some((i) => i.code === "RENDER_SKIPPED") ? "\uFF08\u6E32\u67D3\u68C0\u67E5\u672A\u505A\uFF1A\u6CA1\u6709\u53EF\u7528\u7684\u6D4F\u89C8\u5668\uFF09" : ""}` : "\u4E0D\u80FD\u5BFC\u5165");
      process.exit(c.ok ? 0 : 1);
    } finally {
      cleanup();
    }
  }
  if (cmd === "migrate-v6") {
    const r = migrateV6(pos[0], pos[1], opt("--proto"), { specName: opt("--spec") });
    console.log(`\u8FC1\u79FB\u5B8C\u6210\uFF1A${pos[1]}\uFF1B\u6E90\u89C4\u8303\u5199\u6B7B\u7684\u5C3A\u5BF8\u539F\u6837\u4FDD\u7559\uFF0C\u4F8B\u5916 ${r.exceptions?.length ?? 0} \u6761\uFF08\u89C1 ${path22.join(pos[1], "../migrate-report.json")}\uFF09`);
    process.exit(0);
  }
  if (cmd === "pack") {
    const { manifest, result } = writePackage(pos[0], pos[1], packOpts());
    console.log(`\u5BFC\u5165\u5305\uFF1A${pos[1]}\uFF08${manifest.components.length} \u4E2A\u7EC4\u4EF6\uFF0C\u5185\u5BB9\u54C8\u5E0C ${manifest.contentHash}\uFF0C\u81EA\u68C0 ${result.ok ? "\u901A\u8FC7" : `${result.errors.length} \u4E2A\u5F85\u4FEE\u590D`}\uFF09`);
    process.exit(0);
  }
  if (cmd === "export-v6") {
    const work = mkdtempSync6(path22.join(os7.tmpdir(), "dskit-export-"));
    try {
      const report2 = migrateV6(pos[0], path22.join(work, "source"), opt("--proto"), { specName: opt("--spec") });
      const { manifest, result } = writePackage(path22.join(work, "source"), pos[1], packOpts(report2));
      console.log(`\u5BFC\u5165\u5305\uFF1A${pos[1]}\uFF08${manifest.components.length} \u4E2A\u7EC4\u4EF6\u3001${manifest.patterns.length} \u4E2A Pattern\uFF0C\u5185\u5BB9\u54C8\u5E0C ${manifest.contentHash}\uFF09`);
      console.log(`\u81EA\u68C0\uFF1A${result.ok ? "\u901A\u8FC7" : "\u4E0D\u901A\u8FC7"}\uFF0C\u9519\u8BEF ${result.errors.length} \u4E2A\u3001\u63D0\u9192 ${result.warnings.length} \u4E2A\uFF1B\u8BE6\u89C1 \u5BFC\u5165\u62A5\u544A.md`);
      process.exit(result.errors.length ? 1 : 0);
    } finally {
      rmSync9(work, { recursive: true, force: true });
    }
  }
}
if (cmd === "store" || cmd === "serve") {
  const opt = (k) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && !["--confirm", "--allow-unchanged"].includes(args[i - 1])));
  const print = (x) => console.log(JSON.stringify(x, null, 2));
  try {
    if (cmd === "serve") {
      const s = await startService({ store: opt("--store"), role: opt("--role") ?? "octo", port: opt("--port") ? Number(opt("--port")) : 0, token: opt("--token") ?? process.env.DS_TOKEN, by: opt("--by") });
      print({ url: s.url, token: s.token, role: opt("--role") ?? "octo", store: opt("--store") });
      await new Promise(() => {});
    }
    const [sub, root, ...rest] = pos;
    const role = sub === "import" || sub === "import-package" ? "admin" : "octo";
    const st = new Store(root, role, process.env.USER ?? role);
    if (sub === "status")
      print(rest[0] ? st.getSystem(rest[0]) : st.listSystems());
    else if (sub === "import")
      print(await st.importSource(rest[0], rest[1], { confirm: args.includes("--confirm") }));
    else if (sub === "import-package")
      print(await st.importPackage(rest[0], { confirm: args.includes("--confirm") }));
    else if (sub === "get")
      print(st.getSource(rest[0], rest[1], rest[2]));
    else if (sub === "put") {
      const f = opt("--file");
      const raw2 = readText(f, "utf8");
      const r = await st.putSource(rest[0], rest[1], rest[2], f.endsWith(".json") ? JSON.parse(raw2) : raw2, Number(opt("--rev")), opt("--summary"));
      print(r);
      process.exit(r.written ? 0 : 1);
    } else if (sub === "preview")
      print(await st.preview(rest[0], opt("--only")?.split(",")));
    else if (sub === "publish")
      print(await st.publish(rest[0], { note: opt("--note") ?? "", version: opt("--version"), allowUnchanged: args.includes("--allow-unchanged") }));
    else if (sub === "rollback")
      print(await st.rollback(rest[0], rest[1]));
    else if (sub === "resolve")
      print(await st.resolve(rest[0], rest[1]));
    else if (sub === "upgrade")
      print(await st.upgrade(rest[0], rest[1]));
    else if (sub === "pending")
      print(st.pendingList(rest[0]).map((p) => ({ id: p.id, by: p.by, at: p.at, kind: p.kind, key: p.key, summary: p.summary })));
    else if (sub === "diff")
      print(st.pendingDiff(rest[0], rest[1]));
    else if (sub === "accept") {
      const r = await st.acceptPending(rest[0], rest[1]);
      print(r);
      process.exit(r.written ? 0 : 1);
    } else if (sub === "reject")
      print(await st.rejectPending(rest[0], rest[1]));
    else {
      console.log(usage);
      process.exit(2);
    }
    process.exit(0);
  } catch (e) {
    if (e instanceof DsError) {
      print({ ok: false, code: e.code, message: e.message, detail: e.detail });
      process.exit(1);
    }
    throw e;
  }
}
console.log(usage);
process.exit(cmd ? 2 : 0);
