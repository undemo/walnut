import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { basicSetup } from "codemirror";
import { useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { configureMath, latex } from "../editor/code.ts";
import { Slider, Toggle, usePrefs } from "./Controls.tsx";
import { fonts } from "./preferences.ts";

const sample = String.raw`\section{Microphone Height}
We measure the delay $\Delta t = t_2 - t_1$.
% Compare the two reflected pulses
See Figure~\ref{fig:echo} for the result.`;
function Code() {
	const { state } = usePrefs();
	const host = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (!host.current) return;
		const view = new EditorView({
			parent: host.current,
			doc: sample,
			selection: { anchor: 32 },
			extensions: [
				basicSetup,
				latex,
				EditorState.readOnly.of(true),
				EditorView.editable.of(false),
			],
		});
		const configure = () => {
			configureMath(view, state.getState().math);
			view.requestMeasure();
		};
		configure();
		const off = state.subscribe(configure);
		return () => {
			off();
			view.destroy();
		};
	}, [state]);
	return <div className="editor code-sample" ref={host} />;
}
export function EditorOptions() {
	const { state } = usePrefs();
	const { font, code } = useStore(state);
	return (
		<>
			<Code />
			<div className="setting-grid">
				<label className="setting">
					代码主题
					<select
						value={code}
						onChange={(e) => state.setState({ code: e.target.value })}
					>
						<option value="auto">跟随全局</option>
						<option value="warm">暖纸学术</option>
						<option value="gray">GitHub 浅灰</option>
						<option value="navy">柔和暗蓝</option>
					</select>
				</label>
				<label className="setting">
					编辑器字体
					<select
						value={font}
						onChange={(e) =>
							state.setState({ font: e.target.value as keyof typeof fonts })
						}
					>
						{Object.entries(fonts).map(([key, name]) => (
							<option value={key} key={key}>
								{name}
							</option>
						))}
					</select>
				</label>
				<Slider name="编辑器字号" id="editor" max={20} />
				<Slider name="行高" id="line" min={1.4} max={2} step={0.05} unit="" />
				<Toggle id="numbers" name="显示行号" note="中英文编辑器共用" />
				<Slider name="行号栏宽度" id="gutter" min={20} max={64} step={1} />
				<Toggle id="math" name="行内 KaTeX" note="光标移入公式时显示源码" />
				<Toggle
					id="follow"
					name="换段后 PDF 跟随源码"
					note="手动滚动 PDF 后暂停跟随"
				/>
			</div>
		</>
	);
}
