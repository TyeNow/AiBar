-- 0007：校本知识库（老师自备资料，按学科召回，注入生成提示词）
--
-- 为什么做这个（★★★ 教学价值核心）：
--   场景云库（B）解决的是「我自己讲过的场景怎么复用」，
--   但老师真正缺的往往是**学校/区里的校本资料**：校本讲义、命题说明、实验指导、
--   常用公式表、错题归纳。这些东西模型不知道，也不该指望模型知道。
--   老师把资料传上来，生成场景时按「学科 + 题目关键词」召回最相关的几段，
--   拼进提示词 —— 于是生成的实验**贴着这所学校的口径**，而不是泛泛而谈。
--
-- 三条硬边界（与前面的缓存 / 云库同口径）：
--   ① **按账号隔离**：资料默认私有，检索只在「自己的 + 明确共享给该账号的」范围内找，
--      绝不会把 A 老师的资料拼进 B 老师的生成请求；
--   ② **不引向量库**：K12 场景下「装个 Chroma + 拉模型」是不可接受的运维负担。
--      这里用**关键词打分 + 中文 bigram** 的经典检索，纯 MySQL 可跑、可备份、可迁移；
--   ③ **资料正文只在召回时出现在提示词里**，不进缓存指纹、不进遥测、不进用量记录。
--
-- 全部语句幂等，可重复跑。

CREATE TABLE IF NOT EXISTS knowledge_docs (
  id            BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_id      BIGINT       NOT NULL COMMENT '上传者账号 id',
  title         VARCHAR(160) NOT NULL COMMENT '资料标题',
  subject       VARCHAR(32)  NULL COMMENT '学科：physics/math/chemistry/biology；空=不限',
  content       MEDIUMTEXT   NOT NULL COMMENT '资料正文（讲义/命题说明/公式表…）',
  tags          VARCHAR(255) NULL COMMENT '逗号分隔的标签，用于检索加权',
  visibility    VARCHAR(16)  NOT NULL DEFAULT 'private' COMMENT 'private | shared',
  use_count     INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '被召回命中的次数',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_kd_owner (owner_id, created_at),
  KEY idx_kd_subject (subject),
  KEY idx_kd_visibility (visibility)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='校本知识库：老师自备资料，生成时按学科+关键词召回';
