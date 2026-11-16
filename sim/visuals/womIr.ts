/// <reference path="./womManager.ts" />

namespace pxsim.visuals {
    export class WomIrModule extends WomModuleBase {
        /** True when mouse hovers or assigned key is held (obstacle detected -> active-low 0) */
        private obstacleDetected = false;
        private isHovering = false;
        private isKeyPressed = false;
        private assignedKey: string | null = null;
        private indicatorCircle: SVGCircleElement;

        constructor(pins: string[]) {
            super({
                moduleType: "ir",
                displayName: "IR",
                pins,
                colSpan: 1,
                rowSpan: 1,
                sprite: "sprites/wom_ir.png",
                padEdge: "top",
                wiredPins: [pins[0]]
            });

            this.indicatorCircle = this.addCircleOverlay(74, 72, 46, "#ef4444", 0.4);
            this.setBadgeText("False", "#64748b");

            this.assignedKey = this.requestKey();
            this.addKeyBadge(26, 24, this.assignedKey);

            this.bindHover((hovering) => {
                this.isHovering = hovering;
                this.refreshDetectionState();
            });

            this.syncPinState();
        }

        private refreshDetectionState(): void {
            this.obstacleDetected = this.isHovering || this.isKeyPressed;
            this.indicatorCircle.setAttribute("opacity", this.obstacleDetected ? "1" : "0");
            this.setBadgeText(this.obstacleDetected ? "True" : "False", this.obstacleDetected ? "#ef4444" : "#64748b");
            this.syncPinState();
            if (typeof runtime !== "undefined" && runtime) {
                runtime.queueDisplayUpdate();
            }
        }

        public onKeyDown(key: string): void {
            if (this.assignedKey && key === this.assignedKey && !this.isKeyPressed) {
                this.isKeyPressed = true;
                this.refreshDetectionState();
            }
        }

        public onKeyUp(key: string): void {
            if (this.assignedKey && key === this.assignedKey && this.isKeyPressed) {
                this.isKeyPressed = false;
                this.refreshDetectionState();
            }
        }

        public onKeyboardModeDisabled(): void {
            if (this.isKeyPressed) {
                this.isKeyPressed = false;
                this.refreshDetectionState();
            }
        }

        private syncPinState(): void {
            // In Module-World.ts: enObstacle.Obstacle = 0, enObstacle.NoObstacle = 1
            this.setDigitalInput(this.pins[0], this.obstacleDetected ? 0 : 1);
        }

        public updateState(): void {
            this.syncPinState();
        }
    }

    WomModuleManager.registerFactory("ir", (pins) => new WomIrModule(pins));
}
