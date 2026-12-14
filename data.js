/**
 * 婚礼数据 · 唯一发布基线（示例数据）
 * ---------------------------------------------------------------
 * 本项目是纯静态 + 一个可选本地服务，没有数据库：
 *   改婚礼信息 = 改这个文件，保存后重新部署即可。
 *
 * 必改项：coupleName / date / location / address / password /
 *         flow（当日流程）/ people（紧急联络）
 *
 * version：每次改完内容加 1。前端用它判断本机草稿是否过期，
 *          避免「改了 data.js 页面还是旧内容」。
 *
 * boardLeadHours：现场页提前多少小时开放。开放之前只显示倒计时，
 *                 不会提前把流程、联系人电话暴露给宾客。0 = 立即显示。
 *
 * album：甜蜜时刻相册，格式 [{ type:'image'|'video', src, caption }]
 *        照片放 assets/album/ 下；视频建议 ≤24MB 或填 mp4 直链。
 *        留空数组时，请柬页不会显示这一块。
 *
 * 安全提示：password 是明文，只用于防误触，不防懂技术的人。
 *          公开部署时请勿在 flow/people 里填写真实手机号。
 */
window.WEDDING_DATA = {
  "version": 1,
  "coupleName": "小明 & 小红",
  "date": "2026-10-01T11:00",
  "location": "示例酒店 · 宴会厅",
  "address": "示例市示例区示例路 1 号",
  "password": "wedding2026",
  "boardLeadHours": 72,
  "album": [],
  "flow": [
    {
      "time": "07:00",
      "task": "新娘妆造",
      "person": "化妆师",
      "role": "跟妆",
      "phone": "13800000001"
    },
    {
      "time": "08:30",
      "task": "婚车集合",
      "person": "车队负责人",
      "role": "接亲车队",
      "phone": "13800000002"
    },
    {
      "time": "10:00",
      "task": "接亲出发",
      "person": "总协调",
      "role": "现场统筹",
      "phone": "13800000003"
    },
    {
      "time": "11:00",
      "task": "仪式开始",
      "person": "司仪",
      "role": "主持",
      "phone": "13800000004"
    },
    {
      "time": "11:40",
      "task": "宴席开餐",
      "person": "酒店经理",
      "role": "餐饮对接",
      "phone": "13800000005"
    }
  ],
  "people": [
    {
      "name": "总协调人",
      "role": "全场调度",
      "phone": "13800000003"
    },
    {
      "name": "酒店经理",
      "role": "场地餐饮",
      "phone": "13800000005"
    },
    {
      "name": "摄影团队",
      "role": "跟拍",
      "phone": "13800000006"
    }
  ]
};
