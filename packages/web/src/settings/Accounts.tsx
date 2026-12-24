import {
	type Account,
	AccountsClient,
	type LoginStep,
	type TranslationModels,
} from "@leaf/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";

const labels = { signed_in: "已登录", env: "服务器已配置", none: "未登录" };
function Step({
	step,
	answer,
	retry,
	fail,
}: {
	step: LoginStep;
	answer: (value: string) => void;
	retry: () => void;
	fail: (error: Error) => void;
}) {
	const link = (url: string, label: string) => (
		<a key={url} href={url} target="_blank" rel="noreferrer">
			{label}
		</a>
	);
	switch (step.type) {
		case "info":
			return (
				<p>
					{step.message}{" "}
					{step.links?.map(({ url, label }) => link(url, label ?? url))}
				</p>
			);
		case "auth_url":
			return link(step.url, "打开登录页");
		case "device_code":
			return (
				<p>
					<button
						type="button"
						title="点击复制"
						className="device-code"
						onClick={() =>
							navigator.clipboard.writeText(step.userCode).catch(fail)
						}
					>
						{step.userCode}
					</button>{" "}
					{link(step.verificationUri, "打开验证页")}
				</p>
			);
		case "select":
			return (
				<>
					<p>{step.message}</p>
					{step.options.map((o) => (
						<button key={o.id} type="button" onClick={() => answer(o.id)}>
							{o.label}
							<small>{o.description}</small>
						</button>
					))}
				</>
			);
		case "prompt":
			return (
				<form
					className="actions"
					action={(data) => answer(String(data.get("text")))}
				>
					<label>
						{step.message}{" "}
						<input
							required
							autoComplete="off"
							name="text"
							type={step.kind === "secret" ? "password" : "text"}
							placeholder={step.placeholder}
						/>
					</label>
					<button type="submit">确定</button>
				</form>
			);
		case "failed":
			return (
				<p role="alert">
					{step.message}{" "}
					<button type="button" onClick={retry}>
						重试
					</button>
				</p>
			);
		case "done":
			return null;
	}
}

/** Both the library and editor use the same login stream. */
export function Accounts({
	address,
	changed,
}: {
	address: URL;
	changed?: (() => void) | undefined;
}) {
	const client = useMemo(() => new AccountsClient(address), [address]);
	const [accounts, setAccounts] = useState<Account[]>([]);
	const [choices, update] = useState<TranslationModels>();
	const [saving, setSaving] = useState(false);
	const [flow, select] = useState<{ provider: string; stream: EventSource }>();
	const [error, warn] = useState("");
	const [steps, set] = useState<LoginStep[]>([]);
	const fail = useCallback((e: Error) => warn(e.message), []);
	const refresh = useCallback(() => {
		warn("");
		client.translator().then(update).catch(fail);
		client.list().then(setAccounts).catch(fail);
	}, [client, fail]);
	useEffect(() => refresh(), [refresh]);
	useEffect(() => () => flow?.stream.close(), [flow]);
	function reload() {
		refresh();
		changed?.();
	}
	async function choose(index: number) {
		warn("");
		setSaving(true);
		const model = choices?.models[index];
		try {
			update(
				await client.translator(
					model ? { provider: model.provider, id: model.id } : null,
				),
			);
		} catch (error) {
			warn(String(error));
		} finally {
			setSaving(false);
		}
	}
	function login(provider: string) {
		warn("");
		set([]);
		const stream = client.login(provider, (step) => {
			if (step.type === "done") {
				select(undefined);
				reload();
				return;
			}
			set((old) =>
				step.type === "failed"
					? [step]
					: [...old.filter((s) => s.type !== step.type), step],
			);
		});
		select({ provider, stream });
	}
	function answer(provider: string, text: string) {
		set((old) => old.filter((s) => s.type !== "prompt" && s.type !== "select"));
		client
			.answer(provider, text)
			.catch((e: Error) => set([{ type: "failed", message: e.message }]));
	}
	const { selected, models = [], automatic } = choices ?? {};
	const fallback = models.find(
		(m) => m.provider === automatic?.provider && m.id === automatic.id,
	);
	const display = (model: TranslationModels["models"][number]) =>
		`${model.account} · ${model.name}`;
	return (
		<section className="setting accounts">
			<h3>账号</h3>
			{accounts.map(({ name, state, provider: id }) => {
				const active = flow?.provider === id;
				const signed = state === "signed_in";
				function click() {
					if (signed) client.logout(id).then(reload).catch(fail);
					else if (active) select(undefined);
					else login(id);
				}
				return (
					<div key={id}>
						<div className="actions">
							<span>{name}</span>
							<small>{labels[state]}</small>
							<button type="button" onClick={click}>
								{signed ? "退出" : active ? "取消" : "登录"}
							</button>
						</div>
						{active &&
							steps.map((step) => (
								<Step
									key={step.type}
									step={step}
									answer={(text) => answer(id, text)}
									fail={fail}
									retry={() => login(id)}
								/>
							))}
					</div>
				);
			})}
			{choices && (
				<div className="actions">
					<span>翻译模型</span>
					{fallback ? (
						<select
							aria-label="翻译模型"
							disabled={saving}
							value={models.findIndex(
								(m) =>
									m.provider === selected?.provider && m.id === selected.id,
							)}
							onChange={(e) => void choose(Number(e.target.value))}
						>
							<option value={-1}>自动（{display(fallback)}）</option>
							{models.map((m, i) => (
								<option key={display(m)} value={i}>
									{display(m)}
								</option>
							))}
						</select>
					) : (
						<small>请先登录上方任一账号</small>
					)}
				</div>
			)}
			{error && <p role="alert">{error}</p>}
		</section>
	);
}
