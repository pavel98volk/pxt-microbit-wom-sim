/// <reference path="./womManager.ts" />

namespace pxsim.visuals {
    export class WomUltrasonicModule extends WomModuleBase {
        private distanceCm = 25;
        private readoutEl: HTMLDivElement;
        private sliderEl: HTMLInputElement;
        private decKey: string | null = null;
        private incKey: string | null = null;
        private keyDistCarry = 0;

        constructor(pins: string[]) {
            super({
                moduleType: "ultrasonic",
                displayName: "Ultrasonic",
                pins,
                colSpan: 2,
                rowSpan: 1,
                sprite: "sprites/wom_ultrasonic.png",
                padEdge: "top",
                wiredPins: pins, // Wire both Trig (pins[0]) and Echo (pins[1])
                showCardBackground: true
            });

            const { container } = this.addControlForeignObject(168, 18, 136, 105);

            const title = document.createElement("div");
            title.style.cssText = "font-weight:bold;color:#38bdf8;font-size:12px;";
            title.textContent = "Distance";

            const readout = document.createElement("div");
            readout.style.cssText = "font-size:16px;font-weight:bold;color:#ffffff;";
            readout.textContent = `${this.distanceCm} cm`;
            this.readoutEl = readout;

            const slider = document.createElement("input");
            slider.type = "range";
            slider.min = "0";
            slider.max = "300";
            slider.value = String(this.distanceCm);
            slider.style.cssText = "width:100%;cursor:pointer;";
            this.sliderEl = slider;

            slider.addEventListener("input", () => {
                this.setDistance(parseInt(slider.value, 10) || 0);
            });

            container.appendChild(title);
            container.appendChild(readout);
            container.appendChild(slider);

            this.decKey = this.requestKey();
            this.incKey = this.requestKey();
            this.addKeyBadge(190, 106, this.decKey, { hint: "−" });
            this.addKeyBadge(282, 106, this.incKey, { hint: "+" });

            this.setBadgeText(`${this.distanceCm}cm`, "#38bdf8");
            this.syncPinState();
        }

        private setDistance(cm: number): void {
            const clamped = Math.max(0, Math.min(300, Math.round(cm)));
            this.distanceCm = clamped;
            this.sliderEl.value = String(clamped);
            this.readoutEl.textContent = `${clamped} cm`;
            this.setBadgeText(`${clamped}cm`, "#38bdf8");
            this.syncPinState();
            if (typeof runtime !== "undefined" && runtime) {
                runtime.queueDisplayUpdate();
            }
        }

        public onKeyDown(key: string): void {
            if (this.decKey && key === this.decKey) {
                this.keyDistCarry = 0;
                this.setDistance(this.distanceCm - 1);
            } else if (this.incKey && key === this.incKey) {
                this.keyDistCarry = 0;
                this.setDistance(this.distanceCm + 1);
            }
        }

        public onKeyTick(
            heldKeys: ReadonlySet<string>,
            dtSec: number,
            getHoldMs: (key: string) => number
        ): void {
            const decHeld = !!(this.decKey && heldKeys.has(this.decKey) && getHoldMs(this.decKey) > 120);
            const incHeld = !!(this.incKey && heldKeys.has(this.incKey) && getHoldMs(this.incKey) > 120);
            if (decHeld === incHeld) {
                this.keyDistCarry = 0;
                return;
            }
            const dir = incHeld ? 1 : -1;
            this.keyDistCarry += dir * 65 * dtSec;
            const step = this.keyDistCarry >= 0 ? Math.floor(this.keyDistCarry) : Math.ceil(this.keyDistCarry);
            if (step !== 0) {
                this.keyDistCarry -= step;
                this.setDistance(this.distanceCm + step);
            }
        }

        public onKeyboardModeDisabled(): void {
            this.keyDistCarry = 0;
        }

        private syncPinState(): void {
            // Ultrasonic reads pulseIn on Echo (pins[1]) and divides by 58
            const echoPin = this.pins[1] || this.pins[0];
            this.setPulseMicros(echoPin, this.distanceCm * 58);
        }

        public updateState(): void {
            this.syncPinState();
        }
    }

    WomModuleManager.registerFactory("ultrasonic", (pins) => new WomUltrasonicModule(pins));
}

