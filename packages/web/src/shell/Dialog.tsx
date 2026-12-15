import { type ReactNode, useLayoutEffect, useRef } from "react";

export function Dialog({
	close,
	children,
	name,
	style,
}: {
	close: () => void;
	children: ReactNode;
	name: string;
	style: string;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	useLayoutEffect(() => {
		const dialog = ref.current;
		dialog?.showModal();
		return () => dialog?.close();
	}, []);
	return (
		<dialog
			className={style}
			ref={ref}
			aria-label={name}
			onCancel={(e) => {
				e.stopPropagation();
				e.preventDefault();
				close();
			}}
			onPointerDown={(e) => {
				if (e.target === e.currentTarget) close();
			}}
		>
			{children}
		</dialog>
	);
}
