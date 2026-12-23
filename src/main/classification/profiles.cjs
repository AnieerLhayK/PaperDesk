const rules = [
  [
    "通信/通感一体化 ISAC",
    /\bISAC\b|integrated sensing|joint (?:radar|sensing)|通感一体化|感知与通信/i,
  ],
  [
    "通信/智能通信",
    /semantic communication|语义通信|智能通信|learning.{0,30}(?:wireless|communication|MIMO)|communication.{0,30}learning/i,
  ],
  ["通信/信道估计", /channel estimation|信道估计/i],
  ["通信/波束赋形", /beamform|波束赋形/i],
  ["通信/RIS", /reconfigurable intelligent surface|\bRIS\b|智能反射面/i],
  ["通信/MIMO", /MIMO|多输入多输出/i],
  ["深度学习/强化学习", /reinforcement learning|强化学习/i],
  ["深度学习/Transformer", /Transformer|self.attention/i],
  ["深度学习", /neural network|deep learning|神经网络|深度学习/i],
  ["数学与优化", /optimization|convex|优化问题|凸优化/i],
  ["通信", /wireless|communication|通信系统/i],
];
const base = [
  "通信",
  "通信/通感一体化 ISAC",
  "通信/智能通信",
  "深度学习",
  "数学与优化",
  "待分类",
];

const PROFILES = {
  default: { id: "default", base: ["待分类"], rules: [] },
  telecom: { id: "telecom", base, rules },
};
function getProfile(id = "default") {
  return Object.hasOwn(PROFILES, id) ? PROFILES[id] : PROFILES.default;
}
function classifyPaper(text, profileId = "default") {
  const matched = getProfile(profileId)
    .rules.filter(([, rule]) => rule.test(text))
    .map(([name]) => name);
  return {
    category: matched[0] || "待分类",
    tags: matched.map((x) => x.split("/").pop()).slice(0, 6),
    matched,
  };
}
module.exports = { PROFILES, getProfile, classifyPaper };
