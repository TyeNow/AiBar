/**
 * 个性化分组（V1.8 T02 拆分：从 SettingsWindow.tsx 原样搬出，逻辑一字未改）。
 * 内容：助手称呼 + 语音 / OCR / 脱敏 / 课堂只读等开关。
 */
import { Toggle } from './controls';
import type { GroupProps } from './types';

export function Personal({ s, set }: GroupProps): JSX.Element {
  return (
    <div className="settings-scroll">
      <div className="set-field">
        <span className="set-label">助手称呼</span>
        <input
          className="text-input"
          type="text"
          value={s.assistantName}
          maxLength={16}
          onChange={(e) => void set({ assistantName: e.target.value })}
        />
      </div>
      <Toggle label="语音播报" desc="回复以语音朗读" checked={s.ttsEnabled} onChange={(v) => void set({ ttsEnabled: v })} />
      {/*
        V1.8.1：原「语音输入」开关已移除。
        原因：语音输入改走 voiceRecognition 云端转写后（D4），麦克风按钮是否出现不再由这个布尔值
        决定——留着它就是一个「勾了不生效」的死开关。按「死控件比没控件更糟」的原则删掉。
        配置入口在「模型与 API → 语音识别」，按钮在未配置时会明确提示，不需要额外开关。
      */}
      {/* V1.8 T06 正名：这里没有本地 OCR 引擎，实际是「截图交给视觉模型读字」，名字不能再叫 OCR */}
      <Toggle
        label="截图读字（模型识图）"
        desc="截图提问时自动填好「请识别图中文字」，交给上面配的视觉模型去读；图片会上传到你填的那个模型服务，不是在本机离线识别"
        checked={s.ocrEnabled}
        onChange={(v) => void set({ ocrEnabled: v })}
      />
      <Toggle
        label="敏感信息脱敏"
        desc="发出前就把学生姓名、身份证号、手机号、邮箱打码，不让这些信息传给模型服务；导出对话时同样打码"
        checked={s.redactSensitive}
        onChange={(v) => void set({ redactSensitive: v })}
      />
      {/* V1.3 课堂只读模式：上课一键锁成「只准提问、不准改设置」，防误触；可逆 */}
      <Toggle
        label="课堂只读模式"
        desc="开启后设置全部锁住，防止上课误触；只留下这个开关本身可以关掉它。提问不受影响"
        checked={s.classroomMode}
        onChange={(v) => void set({ classroomMode: v })}
      />
      <p className="settings-note">「助手称呼」会显示在关于页与实况窗标题。</p>
    </div>
  );
}
