/// <reference path="./womManager.ts" />

namespace pxsim.visuals {
    export class WomJoystickModule extends WomModuleBase {
        private xVal = 512;
        private yVal = 512;
        private dx = 0;
        private dy = 0;
        private stickGroup: SVGGElement;
        private springAnimId: number | null = null;
        private isMouseDragging = false;
        private keyBinding: WomJoystickKeyBinding | null = null;
        private heldDirKeys: Set<string> = new Set();
        private readonly centerX = 74;
        private readonly centerY = 72;
        private readonly maxRadius = 12;
        private readonly stickSize = 60;

        constructor(pins: string[]) {
            super({
                moduleType: "joystick",
                displayName: "Joystick",
                pins,
                colSpan: 1,
                rowSpan: 1,
                sprite: "sprites/wom_joystick_base.png",
                padEdge: "right",
                wiredPins: pins // Wire both X (pins[0]) and Y (pins[1])
            });

            const { group } = this.addSvgOverlay(
                "sprites/joystick_stick.svg",
                this.centerX - this.stickSize / 2,
                this.centerY - this.stickSize / 2,
                this.stickSize,
                this.stickSize
            );
            this.stickGroup = group;
            this.stickGroup.style.cursor = "grab";

            const updateFromPointer = (clientX: number, clientY: number) => {
                const rect = this.element.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const localX = ((clientX - rect.left) / rect.width) * this.width;
                const localY = ((clientY - rect.top) / rect.height) * this.height;
                let dx = (localX - this.centerX) * 0.25;
                let dy = (localY - this.centerY) * 0.25;
                const dist = Math.hypot(dx, dy);
                if (dist > this.maxRadius) {
                    dx = (dx / dist) * this.maxRadius;
                    dy = (dy / dist) * this.maxRadius;
                }
                this.applyOffset(dx, dy);
            };

            this.element.style.cursor = "grab";
            this.element.addEventListener("pointerdown", (e: PointerEvent) => {
                e.stopPropagation();
                this.stopSpring();
                this.isMouseDragging = true;
                this.element.style.cursor = "grabbing";
                this.stickGroup.style.cursor = "grabbing";
                if (this.element.setPointerCapture) {
                    try {
                        this.element.setPointerCapture(e.pointerId);
                    } catch (_) {}
                }
                updateFromPointer(e.clientX, e.clientY);
            });

            this.element.addEventListener("pointermove", (e: PointerEvent) => {
                if (!this.isMouseDragging) return;
                e.stopPropagation();
                updateFromPointer(e.clientX, e.clientY);
            });

            const releaseStick = (e: PointerEvent) => {
                if (!this.isMouseDragging) return;
                this.isMouseDragging = false;
                this.element.style.cursor = "grab";
                this.stickGroup.style.cursor = "grab";
                if (this.element.releasePointerCapture) {
                    try {
                        this.element.releasePointerCapture(e.pointerId);
                    } catch (_) {}
                }
                if (this.heldDirKeys.size > 0) {
                    this.updateFromHeldKeys();
                } else {
                    this.springBackToCenter();
                }
            };

            this.element.addEventListener("pointerup", releaseStick);
            this.element.addEventListener("pointerleave", releaseStick);
            this.element.addEventListener("pointercancel", releaseStick);

            // 1st Rocker gets arrow keys, 2nd gets WASD, 3rd+ gets no keys/overlay
            this.keyBinding = WomKeyboardManager.getInstance().assignJoystickKeys();
            if (this.keyBinding) {
                this.addKeyBadge(74, 22, this.keyBinding.labels.up, { matchKey: this.keyBinding.up });
                this.addKeyBadge(74, 122, this.keyBinding.labels.down, { matchKey: this.keyBinding.down });
                this.addKeyBadge(24, 72, this.keyBinding.labels.left, { matchKey: this.keyBinding.left });
                this.addKeyBadge(124, 72, this.keyBinding.labels.right, { matchKey: this.keyBinding.right });
            }

            this.setBadgeText("Center", "#64748b");
            this.syncPinState();
        }

        private stopSpring(): void {
            if (this.springAnimId !== null) {
                cancelAnimationFrame(this.springAnimId);
                this.springAnimId = null;
            }
        }

        private applyOffset(dx: number, dy: number, overrideXVal?: number, overrideYVal?: number): void {
            this.dx = dx;
            this.dy = dy;
            const x = this.centerX - this.stickSize / 2 + dx;
            const y = this.centerY - this.stickSize / 2 + dy;
            this.stickGroup.setAttribute("transform", `translate(${x}, ${y})`);

            // Map (-maxRadius..+maxRadius) to (0..1023)
            // In Module-World.ts: x < 100 = Left, x > 700 = Right; y < 100 = Down, y > 700 = Up
            this.xVal = overrideXVal !== undefined
                ? overrideXVal
                : Math.max(0, Math.min(1023, Math.round(((dx / this.maxRadius) + 1) * 511.5)));
            this.yVal = overrideYVal !== undefined
                ? overrideYVal
                : Math.max(0, Math.min(1023, Math.round(((-dy / this.maxRadius) + 1) * 511.5)));

            const dirLabel = this.getDirectionLabel();
            this.setBadgeText(dirLabel, dirLabel === "Center" ? "#64748b" : "#38bdf8");
            this.syncPinState();
            if (typeof runtime !== "undefined" && runtime) {
                runtime.queueDisplayUpdate();
            }
        }

        private springBackToCenter(): void {
            this.stopSpring();
            const step = () => {
                const nextDx = this.dx * 0.65;
                const nextDy = this.dy * 0.65;
                if (Math.hypot(nextDx, nextDy) < 0.5) {
                    this.dx = 0;
                    this.dy = 0;
                    const x = this.centerX - this.stickSize / 2;
                    const y = this.centerY - this.stickSize / 2;
                    this.stickGroup.setAttribute("transform", `translate(${x}, ${y})`);
                    this.xVal = 512;
                    this.yVal = 512;
                    this.setBadgeText("Center", "#64748b");
                    this.syncPinState();
                    this.springAnimId = null;
                    if (typeof runtime !== "undefined" && runtime) {
                        runtime.queueDisplayUpdate();
                    }
                    return;
                }
                this.applyOffset(nextDx, nextDy);
                this.springAnimId = requestAnimationFrame(step);
            };
            this.springAnimId = requestAnimationFrame(step);
        }

        private updateFromHeldKeys(): void {
            if (!this.keyBinding) return;
            const dirX =
                (this.heldDirKeys.has(this.keyBinding.right) ? 1 : 0) -
                (this.heldDirKeys.has(this.keyBinding.left) ? 1 : 0);
            const dirY =
                (this.heldDirKeys.has(this.keyBinding.down) ? 1 : 0) -
                (this.heldDirKeys.has(this.keyBinding.up) ? 1 : 0);

            if (dirX === 0 && dirY === 0) {
                if (!this.isMouseDragging) {
                    this.springBackToCenter();
                }
                return;
            }

            if (this.isMouseDragging) return;
            this.stopSpring();
            const len = Math.hypot(dirX, dirY);
            const visDx = len > 0 ? (dirX / len) * this.maxRadius : 0;
            const visDy = len > 0 ? (dirY / len) * this.maxRadius : 0;
            const xVal = dirX < 0 ? 0 : dirX > 0 ? 1023 : 512;
            const yVal = dirY < 0 ? 1023 : dirY > 0 ? 0 : 512;
            this.applyOffset(visDx, visDy, xVal, yVal);
        }

        public onKeyDown(key: string): void {
            if (!this.keyBinding) return;
            if (
                key === this.keyBinding.up ||
                key === this.keyBinding.down ||
                key === this.keyBinding.left ||
                key === this.keyBinding.right
            ) {
                this.heldDirKeys.add(key);
                this.updateFromHeldKeys();
            }
        }

        public onKeyUp(key: string): void {
            if (!this.keyBinding) return;
            if (this.heldDirKeys.delete(key)) {
                this.updateFromHeldKeys();
            }
        }

        public onKeyboardModeDisabled(): void {
            if (this.heldDirKeys.size > 0) {
                this.heldDirKeys.clear();
                if (!this.isMouseDragging && (this.dx !== 0 || this.dy !== 0)) {
                    this.springBackToCenter();
                }
            }
        }

        public dispose(): void {
            WomKeyboardManager.getInstance().returnJoystickKeys(this.keyBinding);
            this.keyBinding = null;
            super.dispose();
        }

        private getDirectionLabel(): string {
            if (this.xVal < 100) return "Left";
            if (this.xVal > 700) return "Right";
            if (this.yVal < 100) return "Down";
            if (this.yVal > 700) return "Up";
            return "Center";
        }

        private syncPinState(): void {
            if (this.pins[0]) this.setAnalogInput(this.pins[0], this.xVal);
            if (this.pins[1]) this.setAnalogInput(this.pins[1], this.yVal);
        }

        public updateState(): void {
            this.syncPinState();
        }
    }

    WomModuleManager.registerFactory(
        "joystick",
        (pins) => new WomJoystickModule(pins),
        (b, args) => {
            const portVal = parseInt(args[0] || "1", 10) || 1;
            const pins = decodeAnalogPort(portVal);
            const mgr = WomModuleManager.get(b);
            if (mgr) mgr.ensureModule("joystick", pins, args);
        }
    );
}
