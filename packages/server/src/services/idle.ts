/** Poll an idle session for process exits. Retried starts back off after repeated failures. */
export class IdleRecovery {
	private timer: ReturnType<typeof setTimeout> | undefined;
	private failures = 0;
	arm(check: (restart: boolean) => Promise<boolean>) {
		clearTimeout(this.timer);
		this.timer = setTimeout(
			async () => {
				const ticket = this.timer;
				const ok = await check(this.failures > 0);
				if (this.timer !== ticket) return;
				this.failures = ok ? 0 : Math.min(4, this.failures + 1);
				this.arm(check);
			},
			250 * 2 ** this.failures,
		);
	}
	clear() {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.failures = 0;
	}
}
