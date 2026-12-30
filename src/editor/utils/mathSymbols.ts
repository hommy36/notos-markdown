export interface LatexSymbol {
  id: string;
  /** 按钮上显示的短标签。 */
  label: string;
  /** 中文名，用作 aria-label 与悬停提示。 */
  name: string;
  /** 无选区时插入的模板；竖线 | 标记插入后光标所在位置。 */
  insert: string;
  /** 有选区时包裹选中文本的模板；@ 代表选中文本，竖线 | 标记光标位置。缺省时用 insert 替换选区。 */
  wrap?: string;
}

export interface LatexGroup {
  id: string;
  name: string;
  symbols: LatexSymbol[];
}

export interface LatexInsertion {
  value: string;
  caret: number;
}

/** 块级公式编辑面板里的 LaTeX 符号按钮，按用途分组。 */
export const MATH_SYMBOL_GROUPS: LatexGroup[] = [
  {
    id: 'structure',
    name: '结构',
    symbols: [
      { id: 'frac', label: '分式', name: '分式', insert: '\\frac{|}{}', wrap: '\\frac{@}{|}' },
      { id: 'sqrt', label: '√', name: '根号', insert: '\\sqrt{|}', wrap: '\\sqrt{@}|' },
      { id: 'nthroot', label: 'ⁿ√', name: 'n 次根', insert: '\\sqrt[|]{}' },
      { id: 'sup', label: 'x²', name: '上标', insert: '^{|}', wrap: '{@}^{|}' },
      { id: 'sub', label: 'xₙ', name: '下标', insert: '_{|}', wrap: '{@}_{|}' },
      { id: 'subsup', label: '上下标', name: '上下标', insert: '_{|}^{}', wrap: '{@}_{|}^{}' },
      { id: 'paren', label: '( )', name: '自适应括号', insert: '\\left(|\\right)' },
      { id: 'abs', label: '|x|', name: '绝对值', insert: '\\left\\vert|\\right\\vert', wrap: '\\left\\vert @\\right\\vert' },
      { id: 'sum', label: '∑', name: '求和', insert: '\\sum_{|}^{}' },
      { id: 'prod', label: '∏', name: '连乘', insert: '\\prod_{|}^{}' },
      { id: 'int', label: '∫', name: '积分', insert: '\\int_{|}^{}' },
      { id: 'iint', label: '∬', name: '二重积分', insert: '\\iint_{|}^{}' },
      { id: 'iiint', label: '∭', name: '三重积分', insert: '\\iiint_{|}' },
      { id: 'oint', label: '∮', name: '环路积分', insert: '\\oint_{|}' },
      { id: 'lim', label: 'lim', name: '极限', insert: '\\lim_{| \\to }' },
      { id: 'binom', label: 'Cⁿₖ', name: '二项式系数', insert: '\\binom{|}{}' },
      { id: 'vec', label: '向量', name: '向量', insert: '\\vec{|}', wrap: '\\vec{@}' },
      { id: 'hat', label: '尖帽', name: '尖帽', insert: '\\hat{|}', wrap: '\\hat{@}' },
      { id: 'bar', label: '横杠', name: '横杠', insert: '\\bar{|}', wrap: '\\bar{@}' },
      { id: 'overline', label: '上划线', name: '上划线', insert: '\\overline{|}', wrap: '\\overline{@}' },
      { id: 'underline', label: '下划线', name: '下划线', insert: '\\underline{|}', wrap: '\\underline{@}' },
      { id: 'boxed', label: '方框', name: '方框', insert: '\\boxed{|}', wrap: '\\boxed{@}' },
      { id: 'cases', label: '分段', name: '分段函数', insert: '\\begin{cases}| & \\\\ & \\end{cases}' },
      { id: 'aligned', label: '对齐', name: '多行对齐', insert: '\\begin{aligned}| & \\\\ & \\end{aligned}' },
    ],
  },
  {
    id: 'matrix',
    name: '矩阵',
    symbols: [
      { id: 'pmatrix', label: '圆括号', name: '圆括号矩阵', insert: '\\begin{pmatrix}| & \\\\ & \\end{pmatrix}' },
      { id: 'bmatrix', label: '方括号', name: '方括号矩阵', insert: '\\begin{bmatrix}| & \\\\ & \\end{bmatrix}' },
      { id: 'Bmatrix', label: '花括号', name: '花括号矩阵', insert: '\\begin{Bmatrix}| & \\\\ & \\end{Bmatrix}' },
      { id: 'vmatrix', label: '行列式', name: '行列式（单竖线）', insert: '\\begin{vmatrix}| & \\\\ & \\end{vmatrix}' },
      { id: 'Vmatrix', label: '双竖线', name: '双竖线行列式', insert: '\\begin{Vmatrix}| & \\\\ & \\end{Vmatrix}' },
      { id: 'matrix', label: '无括号', name: '无括号矩阵', insert: '\\begin{matrix}| & \\\\ & \\end{matrix}' },
    ],
  },
  {
    id: 'greek',
    name: '希腊字母',
    symbols: [
      { id: 'alpha', label: 'α', name: 'alpha', insert: '\\alpha |' },
      { id: 'beta', label: 'β', name: 'beta', insert: '\\beta |' },
      { id: 'gamma', label: 'γ', name: 'gamma', insert: '\\gamma |' },
      { id: 'delta', label: 'δ', name: 'delta', insert: '\\delta |' },
      { id: 'epsilon', label: 'ϵ', name: 'epsilon', insert: '\\epsilon |' },
      { id: 'varepsilon', label: 'ε', name: 'varepsilon', insert: '\\varepsilon |' },
      { id: 'zeta', label: 'ζ', name: 'zeta', insert: '\\zeta |' },
      { id: 'eta', label: 'η', name: 'eta', insert: '\\eta |' },
      { id: 'theta', label: 'θ', name: 'theta', insert: '\\theta |' },
      { id: 'vartheta', label: 'ϑ', name: 'vartheta', insert: '\\vartheta |' },
      { id: 'iota', label: 'ι', name: 'iota', insert: '\\iota |' },
      { id: 'kappa', label: 'κ', name: 'kappa', insert: '\\kappa |' },
      { id: 'lambda', label: 'λ', name: 'lambda', insert: '\\lambda |' },
      { id: 'mu', label: 'μ', name: 'mu', insert: '\\mu |' },
      { id: 'nu', label: 'ν', name: 'nu', insert: '\\nu |' },
      { id: 'xi', label: 'ξ', name: 'xi', insert: '\\xi |' },
      { id: 'pi', label: 'π', name: 'pi', insert: '\\pi |' },
      { id: 'rho', label: 'ρ', name: 'rho', insert: '\\rho |' },
      { id: 'varrho', label: 'ϱ', name: 'varrho', insert: '\\varrho |' },
      { id: 'sigma', label: 'σ', name: 'sigma', insert: '\\sigma |' },
      { id: 'tau', label: 'τ', name: 'tau', insert: '\\tau |' },
      { id: 'upsilon', label: 'υ', name: 'upsilon', insert: '\\upsilon |' },
      { id: 'phi', label: 'ϕ', name: 'phi', insert: '\\phi |' },
      { id: 'varphi', label: 'φ', name: 'varphi', insert: '\\varphi |' },
      { id: 'chi', label: 'χ', name: 'chi', insert: '\\chi |' },
      { id: 'psi', label: 'ψ', name: 'psi', insert: '\\psi |' },
      { id: 'omega', label: 'ω', name: 'omega', insert: '\\omega |' },
      { id: 'Gamma', label: 'Γ', name: 'Gamma', insert: '\\Gamma |' },
      { id: 'Delta', label: 'Δ', name: 'Delta', insert: '\\Delta |' },
      { id: 'Theta', label: 'Θ', name: 'Theta', insert: '\\Theta |' },
      { id: 'Lambda', label: 'Λ', name: 'Lambda', insert: '\\Lambda |' },
      { id: 'Xi', label: 'Ξ', name: 'Xi', insert: '\\Xi |' },
      { id: 'Pi', label: 'Π', name: 'Pi', insert: '\\Pi |' },
      { id: 'Sigma', label: 'Σ', name: 'Sigma', insert: '\\Sigma |' },
      { id: 'Upsilon', label: 'Υ', name: 'Upsilon', insert: '\\Upsilon |' },
      { id: 'Phi', label: 'Φ', name: 'Phi', insert: '\\Phi |' },
      { id: 'Psi', label: 'Ψ', name: 'Psi', insert: '\\Psi |' },
      { id: 'Omega', label: 'Ω', name: 'Omega', insert: '\\Omega |' },
    ],
  },
  {
    id: 'operator',
    name: '运算符',
    symbols: [
      { id: 'times', label: '×', name: '乘号', insert: '\\times |' },
      { id: 'div', label: '÷', name: '除号', insert: '\\div |' },
      { id: 'pm', label: '±', name: '正负号', insert: '\\pm |' },
      { id: 'mp', label: '∓', name: '负正号', insert: '\\mp |' },
      { id: 'cdot', label: '·', name: '点乘', insert: '\\cdot |' },
      { id: 'ast', label: '∗', name: '星号', insert: '\\ast |' },
      { id: 'circ', label: '∘', name: '复合', insert: '\\circ |' },
      { id: 'oplus', label: '⊕', name: '异或', insert: '\\oplus |' },
      { id: 'otimes', label: '⊗', name: '张量积', insert: '\\otimes |' },
      { id: 'odot', label: '⊙', name: '圈点', insert: '\\odot |' },
      { id: 'cup', label: '∪', name: '并集', insert: '\\cup |' },
      { id: 'cap', label: '∩', name: '交集', insert: '\\cap |' },
      { id: 'setminus', label: '∖', name: '差集', insert: '\\setminus |' },
      { id: 'wedge', label: '∧', name: '逻辑与', insert: '\\wedge |' },
      { id: 'vee', label: '∨', name: '逻辑或', insert: '\\vee |' },
      { id: 'neg', label: '¬', name: '逻辑非', insert: '\\neg |' },
    ],
  },
  {
    id: 'relation',
    name: '关系',
    symbols: [
      { id: 'le', label: '≤', name: '小于等于', insert: '\\leq |' },
      { id: 'ge', label: '≥', name: '大于等于', insert: '\\geq |' },
      { id: 'ne', label: '≠', name: '不等于', insert: '\\neq |' },
      { id: 'approx', label: '≈', name: '约等于', insert: '\\approx |' },
      { id: 'equiv', label: '≡', name: '恒等于', insert: '\\equiv |' },
      { id: 'sim', label: '∼', name: '相似', insert: '\\sim |' },
      { id: 'simeq', label: '≃', name: '渐近等于', insert: '\\simeq |' },
      { id: 'cong', label: '≅', name: '全等', insert: '\\cong |' },
      { id: 'll', label: '≪', name: '远小于', insert: '\\ll |' },
      { id: 'gg', label: '≫', name: '远大于', insert: '\\gg |' },
      { id: 'propto', label: '∝', name: '正比于', insert: '\\propto |' },
      { id: 'in', label: '∈', name: '属于', insert: '\\in |' },
      { id: 'notin', label: '∉', name: '不属于', insert: '\\notin |' },
      { id: 'subset', label: '⊂', name: '真子集', insert: '\\subset |' },
      { id: 'supset', label: '⊃', name: '超集', insert: '\\supset |' },
      { id: 'subseteq', label: '⊆', name: '子集', insert: '\\subseteq |' },
      { id: 'supseteq', label: '⊇', name: '包含', insert: '\\supseteq |' },
      { id: 'perp', label: '⊥', name: '垂直', insert: '\\perp |' },
      { id: 'parallel', label: '∥', name: '平行', insert: '\\parallel |' },
      { id: 'angle', label: '∠', name: '角', insert: '\\angle |' },
      { id: 'therefore', label: '∴', name: '所以', insert: '\\therefore |' },
      { id: 'because', label: '∵', name: '因为', insert: '\\because |' },
    ],
  },
  {
    id: 'arrow',
    name: '箭头',
    symbols: [
      { id: 'to', label: '→', name: '右箭头', insert: '\\to |' },
      { id: 'leftarrow', label: '←', name: '左箭头', insert: '\\leftarrow |' },
      { id: 'leftrightarrow', label: '↔', name: '双向箭头', insert: '\\leftrightarrow |' },
      { id: 'Rightarrow', label: '⇒', name: '推出', insert: '\\Rightarrow |' },
      { id: 'Leftarrow', label: '⇐', name: '反向推出', insert: '\\Leftarrow |' },
      { id: 'Leftrightarrow', label: '⇔', name: '等价', insert: '\\Leftrightarrow |' },
      { id: 'mapsto', label: '↦', name: '映射', insert: '\\mapsto |' },
      { id: 'uparrow', label: '↑', name: '上箭头', insert: '\\uparrow |' },
      { id: 'downarrow', label: '↓', name: '下箭头', insert: '\\downarrow |' },
      { id: 'updownarrow', label: '↕', name: '上下箭头', insert: '\\updownarrow |' },
      { id: 'longrightarrow', label: '⟶', name: '长右箭头', insert: '\\longrightarrow |' },
      { id: 'longleftarrow', label: '⟵', name: '长左箭头', insert: '\\longleftarrow |' },
    ],
  },
  {
    id: 'function',
    name: '函数',
    symbols: [
      { id: 'sin', label: 'sin', name: '正弦', insert: '\\sin |' },
      { id: 'cos', label: 'cos', name: '余弦', insert: '\\cos |' },
      { id: 'tan', label: 'tan', name: '正切', insert: '\\tan |' },
      { id: 'cot', label: 'cot', name: '余切', insert: '\\cot |' },
      { id: 'sec', label: 'sec', name: '正割', insert: '\\sec |' },
      { id: 'csc', label: 'csc', name: '余割', insert: '\\csc |' },
      { id: 'arcsin', label: 'arcsin', name: '反正弦', insert: '\\arcsin |' },
      { id: 'arccos', label: 'arccos', name: '反余弦', insert: '\\arccos |' },
      { id: 'arctan', label: 'arctan', name: '反正切', insert: '\\arctan |' },
      { id: 'sinh', label: 'sinh', name: '双曲正弦', insert: '\\sinh |' },
      { id: 'cosh', label: 'cosh', name: '双曲余弦', insert: '\\cosh |' },
      { id: 'tanh', label: 'tanh', name: '双曲正切', insert: '\\tanh |' },
      { id: 'log', label: 'log', name: '对数', insert: '\\log |' },
      { id: 'ln', label: 'ln', name: '自然对数', insert: '\\ln |' },
      { id: 'lg', label: 'lg', name: '常用对数', insert: '\\lg |' },
      { id: 'exp', label: 'exp', name: '指数', insert: '\\exp |' },
      { id: 'max', label: 'max', name: '最大值', insert: '\\max |' },
      { id: 'min', label: 'min', name: '最小值', insert: '\\min |' },
      { id: 'inf', label: 'inf', name: '下确界', insert: '\\inf |' },
      { id: 'det', label: 'det', name: '行列式', insert: '\\det |' },
      { id: 'gcd', label: 'gcd', name: '最大公约数', insert: '\\gcd |' },
    ],
  },
  {
    id: 'misc',
    name: '常用',
    symbols: [
      { id: 'infty', label: '∞', name: '无穷', insert: '\\infty |' },
      { id: 'partial', label: '∂', name: '偏导', insert: '\\partial |' },
      { id: 'nabla', label: '∇', name: '梯度', insert: '\\nabla |' },
      { id: 'emptyset', label: '∅', name: '空集', insert: '\\emptyset |' },
      { id: 'forall', label: '∀', name: '任意', insert: '\\forall |' },
      { id: 'exists', label: '∃', name: '存在', insert: '\\exists |' },
      { id: 'aleph', label: 'ℵ', name: '阿列夫', insert: '\\aleph |' },
      { id: 'hbar', label: 'ℏ', name: '约化普朗克常数', insert: '\\hbar |' },
      { id: 'ell', label: 'ℓ', name: '手写体 l', insert: '\\ell |' },
      { id: 'cdots', label: '⋯', name: '居中省略号', insert: '\\cdots |' },
      { id: 'ldots', label: '…', name: '省略号', insert: '\\ldots |' },
      { id: 'vdots', label: '⋮', name: '竖向省略号', insert: '\\vdots |' },
      { id: 'ddots', label: '⋱', name: '斜向省略号', insert: '\\ddots |' },
    ],
  },
];

/**
 * 把符号模板插入到 value 的 [start, end) 区间，返回新文本与插入后的光标位置。
 *
 * - 有选区且符号提供了 wrap 时用 wrap 包裹选中文本（@ 替换为选中文本），否则用 insert；
 * - 模板里的竖线 | 只作为光标标记，不会留在结果里；没有标记时光标停在插入文本末尾；
 * - 越界的光标 / 选区位置会被收敛到 [0, value.length]；
 * - 选中文本里含有 @ 或 | 也不会被误当作占位符。
 */
export function applyLatexSymbol(
  value: string,
  start: number,
  end: number,
  symbol: Pick<LatexSymbol, 'insert' | 'wrap'>,
): LatexInsertion {
  const length = value.length;
  const from = Math.max(0, Math.min(Math.floor(Number.isFinite(start) ? start : length), length));
  const to = Math.max(from, Math.min(Math.floor(Number.isFinite(end) ? end : from), length));
  const selected = value.slice(from, to);
  const useWrap = selected.length > 0 && typeof symbol.wrap === 'string';
  const template = useWrap ? (symbol.wrap as string) : symbol.insert;
  let body = '';
  let caret = -1;
  for (let i = 0; i < template.length; i += 1) {
    const ch = template[i];
    if (ch === '@') {
      body += selected;
    } else if (ch === '|') {
      if (caret === -1) caret = body.length;
    } else {
      body += ch;
    }
  }
  if (caret === -1) caret = body.length;
  return {
    value: value.slice(0, from) + body + value.slice(to),
    caret: from + caret,
  };
}
