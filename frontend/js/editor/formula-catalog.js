function topic(id, label, rows) {
  return { id, label, items: rows.map(([slug, name, tex, block = false]) => ({ id: `${id}-${slug}`, label: name, tex, block })) };
}

export const FORMULA_CATALOG = [
  { id: 'math', label: 'Toán', topics: [
    topic('fractions', 'Phân số và căn', [
      ['frac', 'Phân số', '\\frac{${1:a}}{${2:b}}$0'], ['dfrac', 'Phân số lớn', '\\dfrac{${1:a}}{${2:b}}$0'],
      ['sqrt', 'Căn bậc hai', '\\sqrt{${1:x}}$0'], ['root', 'Căn bậc n', '\\sqrt[${1:n}]{${2:x}}$0'],
      ['binom', 'Tổ hợp', '\\binom{${1:n}}{${2:k}}$0'], ['abs', 'Giá trị tuyệt đối', '\\left|${1:x}\\right|$0'],
      ['norm', 'Chuẩn vectơ', '\\left\\|${1:v}\\right\\|$0'], ['floor', 'Phần nguyên', '\\left\\lfloor ${1:x} \\right\\rfloor$0'],
    ]),
    topic('powers', 'Lũy thừa và logarit', [
      ['power', 'Lũy thừa', '${1:x}^{${2:n}}$0'], ['subscript', 'Chỉ số dưới', '${1:a}_{${2:n}}$0'],
      ['logbase', 'Logarit cơ số b', '\\log_{${1:b}}\\left(${2:x}\\right)$0'], ['logten', 'Logarit thập phân', '\\log_{10}\\left(${1:x}\\right)$0'],
      ['ln', 'Logarit tự nhiên', '\\ln\\left(${1:x}\\right)$0'], ['exp', 'Hàm mũ', 'e^{${1:x}}$0'],
      ['inverse', 'Lũy thừa âm', '${1:x}^{-${2:n}}$0'], ['rootpower', 'Dạng căn', '${1:x}^{\\frac{${2:1}}{${3:n}}}$0'],
    ]),
    topic('calculus', 'Giải tích', [
      ['derivative', 'Đạo hàm', "\\frac{d${1:y}}{d${2:x}}$0"], ['second-derivative', 'Đạo hàm cấp hai', "\\frac{d^2${1:y}}{d${2:x}^2}$0"],
      ['partial', 'Đạo hàm riêng', '\\frac{\\partial ${1:f}}{\\partial ${2:x}}$0'], ['integral', 'Tích phân', '\\int ${1:f(x)}\\,d${2:x}$0', true],
      ['definite-integral', 'Tích phân xác định', '\\int_{${1:a}}^{${2:b}} ${3:f(x)}\\,d${4:x}$0', true], ['limit', 'Giới hạn', '\\lim_{${1:x}\\to ${2:a}} ${3:f(x)}$0'],
      ['sum', 'Tổng', '\\sum_{${1:i=1}}^{${2:n}} ${3:a_i}$0'], ['product', 'Tích', '\\prod_{${1:i=1}}^{${2:n}} ${3:a_i}$0'],
    ]),
    topic('matrices', 'Ma trận và hệ phương trình', [
      ['matrix2', 'Ma trận 2×2', '\\begin{bmatrix}${1:a}&${2:b}\\\\${3:c}&${4:d}\\end{bmatrix}$0', true],
      ['matrix3', 'Ma trận 3×3', '\\begin{bmatrix}${1:a}&${2:b}&${3:c}\\\\${4:d}&${5:e}&${6:f}\\\\${7:g}&${8:h}&${9:i}\\end{bmatrix}$0', true],
      ['det', 'Định thức', '\\det\\left(${1:A}\\right)$0'], ['transpose', 'Ma trận chuyển vị', '${1:A}^{\\mathsf{T}}$0'],
      ['inverse', 'Ma trận nghịch đảo', '${1:A}^{-1}$0'], ['system2', 'Hệ hai phương trình', '\\begin{cases}${1:a_1x+b_1y=c_1}\\\\${2:a_2x+b_2y=c_2}\\end{cases}$0', true],
      ['vector', 'Vectơ cột', '\\begin{pmatrix}${1:x}\\\\${2:y}\\end{pmatrix}$0'], ['identity', 'Ma trận đơn vị', '\\begin{pmatrix}1&0\\\\0&1\\end{pmatrix}$0'],
    ]),
    topic('relations', 'Quan hệ và tập hợp', [
      ['in', 'Thuộc', '${1:x}\\in ${2:A}$0'], ['not-in', 'Không thuộc', '${1:x}\\notin ${2:A}$0'],
      ['subset', 'Tập con', '${1:A}\\subseteq ${2:B}$0'], ['union', 'Hợp', '${1:A}\\cup ${2:B}$0'],
      ['intersection', 'Giao', '${1:A}\\cap ${2:B}$0'], ['setminus', 'Hiệu hai tập', '${1:A}\\setminus ${2:B}$0'],
      ['forall', 'Với mọi', '\\forall ${1:x}\\in ${2:A}$0'], ['exists', 'Tồn tại', '\\exists ${1:x}\\in ${2:A}$0'],
    ]),
  ] },
  { id: 'physics', label: 'Lý', topics: [
    topic('mechanics', 'Cơ học', [
      ['speed', 'Vận tốc', 'v=\\frac{${1:s}}{${2:t}}$0'], ['acceleration', 'Gia tốc', 'a=\\frac{\\Delta ${1:v}}{\\Delta ${2:t}}$0'],
      ['newton2', 'Định luật II Newton', '\\sum ${1:F}=m${2:a}$0'], ['momentum', 'Động lượng', '${1:p}=m${2:v}$0'],
      ['kinetic', 'Động năng', 'W_{\\mathrm{kin}}=\\frac{1}{2}m${1:v}^2$0'], ['potential', 'Thế năng trọng trường', 'W_{\\mathrm{t}}=m${1:g}${2:h}$0'],
      ['moment', 'Mômen lực', 'M=${1:F}\\cdot ${2:d}$0'], ['density', 'Khối lượng riêng', '\\rho=\\frac{${1:m}}{${2:V}}$0'],
    ]),
    topic('electric', 'Điện và từ trường', [
      ['ohm', 'Định luật Ohm', 'U=${1:I}\\,${2:R}$0'], ['power', 'Công suất điện', 'P=${1:U}\\,${2:I}$0'],
      ['charge', 'Điện lượng', 'q=${1:I}\\,${2:t}$0'], ['coulomb', 'Định luật Coulomb', 'F=k\\frac{|${1:q_1q_2}|}{${2:r^2}}$0'],
      ['field', 'Cường độ điện trường', 'E=\\frac{${1:F}}{${2:q}}$0'], ['flux', 'Từ thông', '\\Phi=${1:B}${2:S}\\cos ${3:\\alpha}$0'],
      ['lorentz', 'Lực Lorentz', 'F=|${1:q}|${2:v}${3:B}\\sin ${4:\\alpha}$0'], ['resistance', 'Điện trở dây dẫn', 'R=\\rho\\frac{${1:l}}{${2:S}}$0'],
    ]),
    topic('waves', 'Quang học và sóng', [
      ['wave-speed', 'Tốc độ truyền sóng', 'v=\\lambda ${1:f}$0'], ['period', 'Chu kỳ', 'T=\\frac{1}{${1:f}}$0'],
      ['snell', 'Định luật khúc xạ', 'n_1\\sin ${1:i}=n_2\\sin ${2:r}$0'], ['lens', 'Thấu kính mỏng', '\\frac{1}{${1:f}}=\\frac{1}{${2:d}}+\\frac{1}{${3:d\\prime}}$0'],
      ['magnification', 'Độ phóng đại', 'k=\\frac{${1:h\\prime}}{${2:h}}$0'], ['interference', 'Giao thoa khe đôi', 'i=\\frac{${1:\\lambda D}}{${2:a}}$0'],
      ['energy-photon', 'Năng lượng photon', 'E=${1:h}${2:f}$0'], ['snell2', 'Chiết suất', 'n=\\frac{${1:c}}{${2:v}}$0'],
    ]),
    topic('thermodynamics', 'Nhiệt động lực học', [
      ['heat', 'Nhiệt lượng', 'Q=${1:m}${2:c}\\Delta ${3:t}$0'], ['first-law', 'Nguyên lý I', '\\Delta U=${1:Q}+${2:A}$0'],
      ['ideal-gas', 'Khí lý tưởng', 'p${1:V}=n${2:R}${3:T}$0'], ['boyle', 'Đẳng nhiệt', 'p_1${1:V_1}=p_2${2:V_2}$0'],
      ['charles', 'Đẳng áp', '\\frac{${1:V_1}}{${2:T_1}}=\\frac{${3:V_2}}{${4:T_2}}$0'], ['efficiency', 'Hiệu suất nhiệt', '\\eta=\\frac{${1:Q_1-Q_2}}{${2:Q_1}}$0'],
      ['entropy', 'Độ biến thiên entropy', '\\Delta S=\\frac{${1:Q}}{${2:T}}$0'], ['calorimetry', 'Cân bằng nhiệt', '\\sum ${1:Q_i}=0$0'],
    ]),
    topic('si-units', 'Đơn vị SI', [
      ['meter', 'Mét', '\\mathrm{${1:m}}$0'], ['second', 'Giây', '\\mathrm{${1:s}}$0'],
      ['kilogram', 'Kilôgam', '\\mathrm{${1:kg}}$0'], ['newton', 'Niutơn', '\\mathrm{${1:N}}=\\mathrm{kg\\,m\\,s^{-2}}$0'],
      ['joule', 'Jun', '\\mathrm{${1:J}}=\\mathrm{N\\,m}$0'], ['watt', 'Oát', '\\mathrm{${1:W}}=\\mathrm{J\\,s^{-1}}$0'],
      ['pascal', 'Pascal', '\\mathrm{${1:Pa}}=\\mathrm{N\\,m^{-2}}$0'], ['coulomb-unit', 'Culông', '\\mathrm{${1:C}}=\\mathrm{A\\,s}$0'],
    ]),
  ] },
  { id: 'chem', label: 'Hóa', topics: [
    topic('equilibrium-ph', 'Cân bằng và pH', [
      ['equilibrium', 'Hằng số cân bằng', 'K_c=\\frac{${1:[C]^c[D]^d}}{${2:[A]^a[B]^b}}$0'], ['ka', 'Hằng số axit', 'K_a=\\frac{${1:[H^+][A^-]}}{${2:[HA]}}$0'],
      ['kb', 'Hằng số bazơ', 'K_b=\\frac{${1:[BH^+][OH^-]}}{${2:[B]}}$0'], ['ph', 'pH', '\\mathrm{pH}=-\\log_{10}\\left(${1:[H^+]}\\right)$0'],
      ['poh', 'pOH', '\\mathrm{pOH}=-\\log_{10}\\left(${1:[OH^-]}\\right)$0'], ['water', 'Tích số ion nước', 'K_w=${1:[H^+]}${2:[OH^-]}$0'],
      ['henderson', 'Henderson–Hasselbalch', '\\mathrm{pH}=\\mathrm{p}K_a+\\log_{10}\\frac{${1:[A^-]}}{${2:[HA]}}$0'],
      ['ice', 'Bảng ICE', '\\begin{array}{c|ccc}${1:}&${2:I}&${3:C}&${4:E}\\\\${5:A}&${6:a}&${7:-x}&${8:a-x}\\end{array}$0', true],
    ]),
    topic('reaction-arrows', 'Mũi tên phản ứng', [
      ['reaction', 'Phản ứng thuận', '\\ce{${1:A} -> ${2:B}}$0'], ['equilibrium-arrow', 'Cân bằng thuận nghịch', '\\ce{${1:A} <=> ${2:B}}$0'],
      ['forward-arrow', 'Phản ứng một chiều', '\\ce{${1:A} -> ${2:B}}$0'], ['reversible', 'Hai chiều', '\\ce{${1:A} <-> ${2:B}}$0'],
      ['precipitate', 'Kết tủa', '\\ce{${1:Ag+} + ${2:Cl-} -> ${3:AgCl v}}$0'], ['gas', 'Khí thoát ra', '\\ce{${1:Zn} + ${2:2H+} -> ${3:Zn^2+} + ${4:H2 ^}}$0'],
      ['heat-arrow', 'Đun nóng', '\\ce{${1:A} ->[${2:t^o}] ${3:B}}$0'], ['catalyst-arrow', 'Xúc tác', '\\ce{${1:A} ->[${2:xt}] ${3:B}}$0'],
    ]),
    topic('indices-charge', 'Chỉ số và điện tích', [
      ['subscript', 'Chỉ số phân tử', '\\mathrm{${1:H}}_{${2:2}}$0'], ['superscript', 'Điện tích ion', '\\mathrm{${1:SO_4}}^{${2:2-}}$0'],
      ['isotope', 'Ký hiệu đồng vị', '{}^{${1:14}}_{${2:6}}\\mathrm{C}$0'], ['concentration', 'Nồng độ mol', 'C_M=\\frac{${1:n}}{${2:V}}$0'],
      ['molality', 'Nồng độ molan', 'C_m=\\frac{${1:n}}{${2:m_{\\mathrm{dm}}}}$0'], ['oxidation', 'Số oxi hóa', '\\overset{${1:+2}}{\\mathrm{Fe}}$0'],
      ['ion', 'Ion tổng quát', '\\mathrm{${1:X}}_{${2:n}}^{${3:m+}}$0'], ['stoich', 'Tỉ lệ hệ số', '\\frac{${1:n_A}}{${2:n_B}}=\\frac{${3:\\nu_A}}{${4:\\nu_B}}$0'],
    ]),
    topic('thermochemistry', 'Nhiệt hóa học', [
      ['enthalpy', 'Biến thiên enthalpy', '\\Delta H=H_{${1:p}}-H_{${2:r}}$0'], ['formation', 'Enthalpy tạo thành', '\\Delta H^\\circ_{${1:f}}$0'],
      ['reaction-enthalpy', 'Enthalpy phản ứng', '\\Delta_rH^\\circ=\\sum ${1:\\nu\\Delta_fH^\\circ}$0'], ['gibbs', 'Năng lượng Gibbs', '\\Delta G=\\Delta H-${1:T}\\Delta ${2:S}$0'],
      ['exothermic', 'Tỏa nhiệt', '\\Delta H<0$0'], ['endothermic', 'Thu nhiệt', '\\Delta H>0$0'],
      ['calorimetry', 'Nhiệt lượng phản ứng', 'q=${1:m}${2:c}\\Delta ${3:T}$0'], ['bond-energy', 'Năng lượng liên kết', '\\Delta H=\\sum ${1:E_{\\mathrm{break}}}-\\sum ${2:E_{\\mathrm{form}}}$0'],
    ]),
    topic('organic', 'Hữu cơ', [
      ['esterification', 'Este hóa', '\\ce{${1:CH3COOH} + ${2:C2H5OH} <=> ${3:CH3COOC2H5} + ${4:H2O}}$0'],
      ['combustion', 'Đốt cháy', '\\ce{${1:CxHy} + ${2:O2} -> ${3:CO2} + ${4:H2O}}$0'],
      ['addition', 'Phản ứng cộng', '\\ce{${1:CH2=CH2} + ${2:Br2} -> ${3:CH2Br-CH2Br}}$0'],
      ['substitution', 'Phản ứng thế', '\\ce{${1:CH4} + ${2:Cl2} ->[${3:hv}] ${4:CH3Cl} + ${5:HCl}}$0'],
      ['polymer', 'Trùng hợp', '\\ce{n ${1:CH2=CH2} -> ${2:(-CH2-CH2-)_n}}$0'],
      ['aldehyde', 'Oxi hóa anđehit', '\\ce{${1:R-CHO} + ${2:[O]} -> ${3:R-COOH}}$0'],
      ['alkene', 'Cộng hiđro', '\\ce{${1:R-CH=CH2} + ${2:H2} ->[${3:Ni}] ${4:R-CH2-CH3}}$0'],
      ['functional', 'Nhóm chức', '\\mathrm{${1:-COOH}}$0'],
    ]),
  ] },
  { id: 'special', label: 'Đặc biệt', topics: [
    topic('greek', 'Chữ cái Hy Lạp', [
      ['alpha', 'Alpha', '\\alpha$0'], ['beta', 'Beta', '\\beta$0'], ['gamma', 'Gamma', '\\gamma$0'], ['delta', 'Delta', '\\Delta$0'],
      ['theta', 'Theta', '\\theta$0'], ['lambda', 'Lambda', '\\lambda$0'], ['mu', 'Mu', '\\mu$0'], ['omega', 'Omega', '\\Omega$0'],
    ]),
    topic('equivalence', 'Ký hiệu suy ra và tương đương', [
      ['implies', 'Suy ra', '\\Rightarrow$0'], ['iff', 'Khi và chỉ khi', '\\Leftrightarrow$0'], ['equiv', 'Tương đương', '\\equiv$0'], ['approx', 'Xấp xỉ', '\\approx$0'],
      ['therefore', 'Do đó', '\\therefore$0'], ['because', 'Bởi vì', '\\because$0'], ['propto', 'Tỉ lệ thuận', '\\propto$0'], ['parallel', 'Song song', '\\parallel$0'],
    ]),
    topic('boxed', 'Đóng khung kết quả', [
      ['boxed', 'Đóng khung', '\\boxed{${1:x}}$0'], ['underbrace', 'Chú thích dưới', '\\underbrace{${1:a+b}}_{${2:note}}$0'],
      ['overbrace', 'Chú thích trên', '\\overbrace{${1:a+b}}^{${2:note}}$0'], ['aligned', 'Căn dấu bằng', '\\begin{aligned}${1:a}&=${2:b}\\\\${3:c}&=${4:d}\\end{aligned}$0', true],
      ['cases', 'Hàm từng đoạn', 'f(x)=\\begin{cases}${1:x^2},&${2:x\\ge0}\\\\${3:-x},&${4:x<0}\\end{cases}$0', true],
      ['vector', 'Vectơ', '\\vec{${1:v}}$0'], ['dot', 'Đạo hàm theo thời gian', '\\dot{${1:x}}$0'], ['hat', 'Vectơ đơn vị', '\\hat{${1:u}}$0'],
    ]),
  ] },
];

export function listFormulaItems() {
  return FORMULA_CATALOG.flatMap((group) => group.topics.flatMap((t) => t.items.map((item) => ({ ...item, groupId: group.id, groupLabel: group.label, topicId: t.id, topicLabel: t.label }))));
}
