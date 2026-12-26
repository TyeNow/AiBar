-- 0008：社区题目样本（fix23）
--
-- 目标：让「解题时优先从社区获得」真正省下模型调用 ——
--   同一道题，只要社区里已经有一份**结构合格**的场景，桌面端直接拿来用，
--   不调上游模型（0 token、0 等待）。这同时解决「生成实验非常慢」和「反复烧钱」。
--
-- 三条隐私硬边界：
--   ① **默认不上传**。桌面端「同意上传题目样本」默认关闭，关着时一个字节都不发；
--   ② **不存题目原文 / 截图**。只存题目指纹（不可逆哈希）与一句可选摘要，
--      截图 base64 永不入库；
--   ③ **匿名**。贡献者只记一个与账号无关的随机匿名 ID，不记账号 id、姓名、学校。
--      想撤回时按 anonymousId 删，绝不需要交出身份。
--
-- 收录门槛：只有 assessSceneStructure() 判定「结构合格」的场景才会进社区，
-- 避免把线上实测那种「实体 3 个 / 读数 0 条」的残缺结果散播给别人。

CREATE TABLE IF NOT EXISTS community_samples (
  id              BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  fingerprint     CHAR(64)     NOT NULL COMMENT '题目指纹（SHA-256，不可逆）',
  anonymous_id    VARCHAR(64)  NOT NULL DEFAULT '' COMMENT '匿名贡献者标识（与账号无关）',
  subject         VARCHAR(32)  NOT NULL DEFAULT '' COMMENT '学科',
  title           VARCHAR(200) NOT NULL DEFAULT '' COMMENT '场景标题',
  question_excerpt VARCHAR(300) NOT NULL DEFAULT '' COMMENT '可选：脱敏后的一句话题目摘要',
  scene_json      MEDIUMTEXT   NOT NULL COMMENT '结构合格的场景 JSON',
  hit_count       INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '被复用的次数',
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_cs_fingerprint (fingerprint),
  KEY idx_cs_subject (subject, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 匿名收集的用户信息：只留聚合计数，不留任何可识别字段
CREATE TABLE IF NOT EXISTS anonymous_events (
  id          BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
  event_kind  VARCHAR(40) NOT NULL COMMENT '事件类型（白名单）',
  app_version VARCHAR(40) NOT NULL DEFAULT '' COMMENT '桌面端版本',
  platform    VARCHAR(20) NOT NULL DEFAULT '' COMMENT 'win32 / darwin / linux',
  subject     VARCHAR(32) NOT NULL DEFAULT '' COMMENT '学科（可选）',
  created_at  DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ae_kind_time (event_kind, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
