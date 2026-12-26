/**
 * 一次性修配置：ClassIsland 目录 + 触发方式 + 关掉「上课禁拖」。
 *
 * 写成文件而不是 `node -e "..."`：反斜杠路径在 bash 双引号里要经过多层转义，
 * 上一次尝试直接把 `C:\Users\...` 写成了 `C:////Users////...`。文件里写最干净。
 */
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(process.env.APPDATA, 'aibar', 'settings.json');
const s = JSON.parse(fs.readFileSync(file, 'utf8'));

// ① ClassIsland 目录：老师给的是解压目录，代码支持它或它下面的 data
s.classIslandDirPath = 'C:\\Users\\TIGER\\Desktop\\ClassIsland_app_windows_x64_full_folder';

// ② 课表来源：必须是 classisland 才会实时重读（默认 imported 是导入快照）
s.scheduleSource = 'classisland';

// ③ 九科触发：从 always 改成 ppt —— 老师选的是「检测到 PPT 才激活」
if (s.activeSubjectModes && typeof s.activeSubjectModes === 'object') {
  for (const k of Object.keys(s.activeSubjectModes)) s.activeSubjectModes[k] = 'ppt';
}

// ④ 关掉「主动模式激活时禁止拖动」——就是它让老师拖不动、误以为坏了
s.activeModeDisableDrag = false;

fs.writeFileSync(file, JSON.stringify(s, null, 2), 'utf8');

const back = JSON.parse(fs.readFileSync(file, 'utf8'));
console.log('写回并回读校验：');
console.log('  classIslandDirPath    =', JSON.stringify(back.classIslandDirPath));
console.log('  scheduleSource        =', JSON.stringify(back.scheduleSource));
console.log('  activeModeDisableDrag =', back.activeModeDisableDrag);
console.log('  activeSubjectModes    =', JSON.stringify(back.activeSubjectModes));
console.log('  路径是否存在          =', fs.existsSync(back.classIslandDirPath));
