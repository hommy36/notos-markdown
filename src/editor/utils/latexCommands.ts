export type LatexCommandKind = '结构' | '希腊字母' | '运算符' | '关系' | '函数' | '环境' | '标注';

export interface LatexCommand {
  /** 不带反斜杠的命令名，如 frac。 */
  name: string;
  /** 接受补全后插入的模板；竖线 | 标记插入后的光标位置（与 applyLatexSymbol 语义一致）。 */
  insert: string;
  /** 列表右侧显示的中文说明。 */
  detail: string;
  kind: LatexCommandKind;
}

export interface LatexCommandQuery {
  /** 包含起始反斜杠的替换起点。 */
  start: number;
  /** 当前光标位置（替换终点）。 */
  end: number;
  /** 已输入的命令名前缀（不含反斜杠、只含字母）。 */
  query: string;
}

/**
 * 常用 LaTeX 命令补全表。
 *
 * 顺序即无前缀时的默认候选顺序：先放最常用的结构命令。
 * insert 里的 | 只作为光标标记，不会真的写入文本。
 */
export const LATEX_COMMANDS: LatexCommand[] = [
  // 结构
  { name: 'frac', insert: '\\frac{|}{}', detail: '分式', kind: '结构' },
  { name: 'sqrt', insert: '\\sqrt{|}', detail: '根号', kind: '结构' },
  { name: 'dfrac', insert: '\\dfrac{|}{}', detail: '行间分式', kind: '结构' },
  { name: 'binom', insert: '\\binom{|}{}', detail: '二项式系数', kind: '结构' },
  { name: 'left', insert: '\\left(|\\right)', detail: '自适应括号', kind: '结构' },
  { name: 'sum', insert: '\\sum_{|}^{}', detail: '求和', kind: '结构' },
  { name: 'int', insert: '\\int_{|}^{}', detail: '积分', kind: '结构' },
  { name: 'prod', insert: '\\prod_{|}^{}', detail: '连乘', kind: '结构' },
  { name: 'iint', insert: '\\iint_{|}^{}', detail: '二重积分', kind: '结构' },
  { name: 'oint', insert: '\\oint_{|}', detail: '环路积分', kind: '结构' },
  { name: 'lim', insert: '\\lim_{| \\to }', detail: '极限', kind: '结构' },
  { name: 'overline', insert: '\\overline{|}', detail: '上划线', kind: '标注' },
  { name: 'underline', insert: '\\underline{|}', detail: '下划线', kind: '标注' },
  { name: 'hat', insert: '\\hat{|}', detail: '尖帽', kind: '标注' },
  { name: 'bar', insert: '\\bar{|}', detail: '横杠', kind: '标注' },
  { name: 'vec', insert: '\\vec{|}', detail: '向量', kind: '标注' },
  { name: 'dot', insert: '\\dot{|}', detail: '单点导数', kind: '标注' },
  { name: 'ddot', insert: '\\ddot{|}', detail: '双点导数', kind: '标注' },
  { name: 'tilde', insert: '\\tilde{|}', detail: '波浪号', kind: '标注' },
  { name: 'mathbb', insert: '\\mathbb{|}', detail: '黑板粗体', kind: '标注' },
  { name: 'mathbf', insert: '\\mathbf{|}', detail: '粗体', kind: '标注' },
  { name: 'mathcal', insert: '\\mathcal{|}', detail: '花体', kind: '标注' },
  { name: 'mathrm', insert: '\\mathrm{|}', detail: '正体', kind: '标注' },
  { name: 'text', insert: '\\text{|}', detail: '公式内文本', kind: '标注' },
  { name: 'boxed', insert: '\\boxed{|}', detail: '方框', kind: '标注' },
  { name: 'tag', insert: '\\tag{|}', detail: '公式编号', kind: '标注' },
  { name: 'label', insert: '\\label{|}', detail: '公式标签', kind: '标注' },
  { name: 'ref', insert: '\\ref{|}', detail: '引用标签', kind: '标注' },
  { name: 'eqref', insert: '\\eqref{|}', detail: '带括号引用', kind: '标注' },
  { name: 'operatorname', insert: '\\operatorname{|}', detail: '自定义运算符', kind: '标注' },
  { name: 'displaystyle', insert: '\\displaystyle|', detail: '行内展示样式', kind: '标注' },
  { name: 'quad', insert: '\\quad|', detail: '1em 间距', kind: '标注' },
  { name: 'qquad', insert: '\\qquad|', detail: '2em 间距', kind: '标注' },
  { name: 'cdots', insert: '\\cdots|', detail: '居中省略号', kind: '标注' },
  { name: 'ldots', insert: '\\ldots|', detail: '底部省略号', kind: '标注' },
  { name: 'vdots', insert: '\\vdots|', detail: '竖向省略号', kind: '标注' },
  { name: 'ddots', insert: '\\ddots|', detail: '斜向省略号', kind: '标注' },

  // 环境
  { name: 'begin', insert: '\\begin{pmatrix}| \\end{pmatrix}', detail: '矩阵环境', kind: '环境' },
  { name: 'pmatrix', insert: '\\begin{pmatrix}| \\end{pmatrix}', detail: '圆括号矩阵', kind: '环境' },
  { name: 'bmatrix', insert: '\\begin{bmatrix}| \\end{bmatrix}', detail: '方括号矩阵', kind: '环境' },
  { name: 'vmatrix', insert: '\\begin{vmatrix}| \\end{vmatrix}', detail: '行列式', kind: '环境' },
  { name: 'cases', insert: '\\begin{cases}| \\end{cases}', detail: '分段函数', kind: '环境' },
  { name: 'aligned', insert: '\\begin{aligned}| \\end{aligned}', detail: '对齐多行', kind: '环境' },
  { name: 'align', insert: '\\begin{align}| \\end{align}', detail: '对齐环境', kind: '环境' },
  { name: 'array', insert: '\\begin{array}{|c|}', detail: '数组', kind: '环境' },
  { name: 'matrix', insert: '\\begin{matrix}| \\end{matrix}', detail: '无括号矩阵', kind: '环境' },

  // 希腊字母
  { name: 'alpha', insert: '\\alpha| ', detail: 'α', kind: '希腊字母' },
  { name: 'beta', insert: '\\beta| ', detail: 'β', kind: '希腊字母' },
  { name: 'gamma', insert: '\\gamma| ', detail: 'γ', kind: '希腊字母' },
  { name: 'delta', insert: '\\delta| ', detail: 'δ', kind: '希腊字母' },
  { name: 'epsilon', insert: '\\epsilon| ', detail: 'ϵ', kind: '希腊字母' },
  { name: 'varepsilon', insert: '\\varepsilon| ', detail: 'ε', kind: '希腊字母' },
  { name: 'zeta', insert: '\\zeta| ', detail: 'ζ', kind: '希腊字母' },
  { name: 'eta', insert: '\\eta| ', detail: 'η', kind: '希腊字母' },
  { name: 'theta', insert: '\\theta| ', detail: 'θ', kind: '希腊字母' },
  { name: 'vartheta', insert: '\\vartheta| ', detail: 'ϑ', kind: '希腊字母' },
  { name: 'iota', insert: '\\iota| ', detail: 'ι', kind: '希腊字母' },
  { name: 'kappa', insert: '\\kappa| ', detail: 'κ', kind: '希腊字母' },
  { name: 'lambda', insert: '\\lambda| ', detail: 'λ', kind: '希腊字母' },
  { name: 'mu', insert: '\\mu| ', detail: 'μ', kind: '希腊字母' },
  { name: 'nu', insert: '\\nu| ', detail: 'ν', kind: '希腊字母' },
  { name: 'xi', insert: '\\xi| ', detail: 'ξ', kind: '希腊字母' },
  { name: 'pi', insert: '\\pi| ', detail: 'π', kind: '希腊字母' },
  { name: 'rho', insert: '\\rho| ', detail: 'ρ', kind: '希腊字母' },
  { name: 'sigma', insert: '\\sigma| ', detail: 'σ', kind: '希腊字母' },
  { name: 'tau', insert: '\\tau| ', detail: 'τ', kind: '希腊字母' },
  { name: 'upsilon', insert: '\\upsilon| ', detail: 'υ', kind: '希腊字母' },
  { name: 'phi', insert: '\\phi| ', detail: 'ϕ', kind: '希腊字母' },
  { name: 'varphi', insert: '\\varphi| ', detail: 'φ', kind: '希腊字母' },
  { name: 'chi', insert: '\\chi| ', detail: 'χ', kind: '希腊字母' },
  { name: 'psi', insert: '\\psi| ', detail: 'ψ', kind: '希腊字母' },
  { name: 'omega', insert: '\\omega| ', detail: 'ω', kind: '希腊字母' },
  { name: 'Gamma', insert: '\\Gamma| ', detail: 'Γ', kind: '希腊字母' },
  { name: 'Delta', insert: '\\Delta| ', detail: 'Δ', kind: '希腊字母' },
  { name: 'Theta', insert: '\\Theta| ', detail: 'Θ', kind: '希腊字母' },
  { name: 'Lambda', insert: '\\Lambda| ', detail: 'Λ', kind: '希腊字母' },
  { name: 'Pi', insert: '\\Pi| ', detail: 'Π', kind: '希腊字母' },
  { name: 'Sigma', insert: '\\Sigma| ', detail: 'Σ', kind: '希腊字母' },
  { name: 'Phi', insert: '\\Phi| ', detail: 'Φ', kind: '希腊字母' },
  { name: 'Psi', insert: '\\Psi| ', detail: 'Ψ', kind: '希腊字母' },
  { name: 'Omega', insert: '\\Omega| ', detail: 'Ω', kind: '希腊字母' },

  // 运算符与关系
  { name: 'times', insert: '\\times| ', detail: '×', kind: '运算符' },
  { name: 'div', insert: '\\div| ', detail: '÷', kind: '运算符' },
  { name: 'pm', insert: '\\pm| ', detail: '±', kind: '运算符' },
  { name: 'mp', insert: '\\mp| ', detail: '∓', kind: '运算符' },
  { name: 'cdot', insert: '\\cdot| ', detail: '·', kind: '运算符' },
  { name: 'ast', insert: '\\ast| ', detail: '∗', kind: '运算符' },
  { name: 'leq', insert: '\\leq| ', detail: '≤', kind: '关系' },
  { name: 'geq', insert: '\\geq| ', detail: '≥', kind: '关系' },
  { name: 'neq', insert: '\\neq| ', detail: '≠', kind: '关系' },
  { name: 'approx', insert: '\\approx| ', detail: '≈', kind: '关系' },
  { name: 'equiv', insert: '\\equiv| ', detail: '≡', kind: '关系' },
  { name: 'sim', insert: '\\sim| ', detail: '∼', kind: '关系' },
  { name: 'propto', insert: '\\propto| ', detail: '∝', kind: '关系' },
  { name: 'in', insert: '\\in| ', detail: '∈', kind: '关系' },
  { name: 'notin', insert: '\\notin| ', detail: '∉', kind: '关系' },
  { name: 'subset', insert: '\\subset| ', detail: '⊂', kind: '关系' },
  { name: 'subseteq', insert: '\\subseteq| ', detail: '⊆', kind: '关系' },
  { name: 'supset', insert: '\\supset| ', detail: '⊃', kind: '关系' },
  { name: 'cup', insert: '\\cup| ', detail: '∪', kind: '关系' },
  { name: 'cap', insert: '\\cap| ', detail: '∩', kind: '关系' },
  { name: 'forall', insert: '\\forall| ', detail: '∀', kind: '关系' },
  { name: 'exists', insert: '\\exists| ', detail: '∃', kind: '关系' },
  { name: 'infty', insert: '\\infty| ', detail: '∞', kind: '运算符' },
  { name: 'partial', insert: '\\partial| ', detail: '∂', kind: '运算符' },
  { name: 'nabla', insert: '\\nabla| ', detail: '∇', kind: '运算符' },
  { name: 'emptyset', insert: '\\emptyset| ', detail: '∅', kind: '运算符' },
  { name: 'to', insert: '\\to| ', detail: '→', kind: '运算符' },
  { name: 'rightarrow', insert: '\\rightarrow| ', detail: '→', kind: '运算符' },
  { name: 'leftarrow', insert: '\\leftarrow| ', detail: '←', kind: '运算符' },
  { name: 'leftrightarrow', insert: '\\leftrightarrow| ', detail: '↔', kind: '运算符' },
  { name: 'Rightarrow', insert: '\\Rightarrow| ', detail: '⇒', kind: '运算符' },
  { name: 'Leftarrow', insert: '\\Leftarrow| ', detail: '⇐', kind: '运算符' },
  { name: 'Leftrightarrow', insert: '\\Leftrightarrow| ', detail: '⇔', kind: '运算符' },
  { name: 'mapsto', insert: '\\mapsto| ', detail: '↦', kind: '运算符' },

  // 函数
  { name: 'sin', insert: '\\sin| ', detail: '正弦', kind: '函数' },
  { name: 'cos', insert: '\\cos| ', detail: '余弦', kind: '函数' },
  { name: 'tan', insert: '\\tan| ', detail: '正切', kind: '函数' },
  { name: 'cot', insert: '\\cot| ', detail: '余切', kind: '函数' },
  { name: 'sec', insert: '\\sec| ', detail: '正割', kind: '函数' },
  { name: 'csc', insert: '\\csc| ', detail: '余割', kind: '函数' },
  { name: 'arcsin', insert: '\\arcsin| ', detail: '反正弦', kind: '函数' },
  { name: 'arccos', insert: '\\arccos| ', detail: '反余弦', kind: '函数' },
  { name: 'arctan', insert: '\\arctan| ', detail: '反正切', kind: '函数' },
  { name: 'log', insert: '\\log_{|}', detail: '对数', kind: '函数' },
  { name: 'ln', insert: '\\ln| ', detail: '自然对数', kind: '函数' },
  { name: 'exp', insert: '\\exp| ', detail: '指数函数', kind: '函数' },
  { name: 'max', insert: '\\max_{|}', detail: '最大值', kind: '函数' },
  { name: 'min', insert: '\\min_{|}', detail: '最小值', kind: '函数' },
  { name: 'sup', insert: '\\sup_{|}', detail: '上确界', kind: '函数' },
  { name: 'inf', insert: '\\inf_{|}', detail: '下确界', kind: '函数' },
  { name: 'det', insert: '\\det| ', detail: '行列式', kind: '函数' },
  { name: 'gcd', insert: '\\gcd| ', detail: '最大公约数', kind: '函数' },
  { name: 'bmod', insert: '\\bmod| ', detail: '模运算', kind: '函数' },
];

function clampIndex(value: number, length: number, fallback: number): number {
  const n = Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(0, Math.min(n, length));
}

/**
 * 找出光标前正在输入的 LaTeX 命令（反斜杠 + 若干字母）。
 *
 * - 前缀必须是一个未被转义的反斜杠：\\alpha 里的反斜杠不算（前面有偶数个连续反斜杠）；
 * - 光标紧跟在反斜杠后面（还没输入字母）也返回空 query，立刻给出候选；
 * - 光标不在命令名上（前面是空格、数字、标点等）时返回 null。
 */
export function findLatexCommandQuery(value: string, caret: number): LatexCommandQuery | null {
  const pos = clampIndex(caret, value.length, value.length);
  let i = pos;
  while (i > 0 && /[A-Za-z]/.test(value[i - 1]!)) i -= 1;
  if (i === 0) return null;
  let slashes = 0;
  let j = i;
  while (j > 0 && value[j - 1] === '\\') {
    slashes += 1;
    j -= 1;
  }
  if (slashes === 0 || slashes % 2 === 0) return null;
  return { start: i - 1, end: pos, query: value.slice(i, pos) };
}

/** 按前缀过滤命令：完全相同 > 前缀匹配 > 包含匹配，保持表内顺序。 */
export function filterLatexCommands(query: string, limit = 14): LatexCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return LATEX_COMMANDS.slice(0, limit);
  const exact: LatexCommand[] = [];
  const prefix: LatexCommand[] = [];
  const contains: LatexCommand[] = [];
  for (const cmd of LATEX_COMMANDS) {
    const name = cmd.name.toLowerCase();
    if (name === q) exact.push(cmd);
    else if (name.startsWith(q)) prefix.push(cmd);
    else if (q.length >= 3 && name.includes(q)) contains.push(cmd);
  }
  return [...exact, ...prefix, ...contains].slice(0, limit);
}
