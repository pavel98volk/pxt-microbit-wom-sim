/// <reference path="./womManager.ts" />

namespace pxsim.visuals {
    export class WomButtonModule extends WomModuleBase {
        /** True when button is currently pressed down (active-low -> 0) */
        private isPressed = false;
        private isMousePressed = false;
        private isKeyPressed = false;
        private assignedKey: string | null = null;
        private shadowCircle: SVGCircleElement;

        constructor(pins: string[]) {
            super({
                moduleType: "button",
                displayName: "Button",
                pins,
                colSpan: 1,
                rowSpan: 1,
                sprite: "sprites/wom_button.png",
                padEdge: "right",
                wiredPins: [pins[0]]
            });

            // Center of the square 136x136 sprite at (6, 4) is (74, 72).
            // Button cap has a radius of ~26px (scaled from native 235x235).
            // Semi-transparent shadow overlay signifies button being pressed.
            this.shadowCircle = this.addCircleOverlay(74, 72, 28, "#000000", 0.45);
            this.setBadgeText("Released", "#64748b");

            this.assignedKey = this.requestKey();
            this.addKeyBadge(26, 24, this.assignedKey);

            this.bindPress(this.element, (pressed) => {
                this.isMousePressed = pressed;
                this.refreshPressedState();
            });

            this.syncPinState();
        }

        private refreshPressedState(): void {
            this.isPressed = this.isMousePressed || this.isKeyPressed;
            this.shadowCircle.setAttribute("opacity", this.isPressed ? "1" : "0");
            this.setBadgeText(this.isPressed ? "Pressed" : "Released", this.isPressed ? "#ef4444" : "#64748b");
            this.syncPinState();
            if (typeof runtime !== "undefined" && runtime) {
                runtime.queueDisplayUpdate();
            }
        }

        public onKeyDown(key: string): void {
            if (this.assignedKey && key === this.assignedKey && !this.isKeyPressed) {
                this.isKeyPressed = true;
                this.refreshPressedState();
            }
        }

        public onKeyUp(key: string): void {
            if (this.assignedKey && key === this.assignedKey && this.isKeyPressed) {
                this.isKeyPressed = false;
                this.refreshPressedState();
            }
        }

        public onKeyboardModeDisabled(): void {
            if (this.isKeyPressed) {
                this.isKeyPressed = false;
                this.refreshPressedState();
            }
        }

        private syncPinState(): void {
            // In Module-World.ts: enButton.Press = 0, enButton.Realse = 1
            this.setDigitalInput(this.pins[0], this.isPressed ? 0 : 1);
        }

        public updateState(): void {
            this.syncPinState();
        }
    }

    WomModuleManager.registerFactory("button", (pins) => new WomButtonModule(pins));
}

