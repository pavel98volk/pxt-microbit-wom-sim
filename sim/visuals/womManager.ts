namespace pxsim.visuals {
    /**
     * Distinct high-contrast wire color for every micro:bit signal pin (P0..P20).
     * Power (+3v3/VCC) and Ground (GND) wires are intentionally never drawn.
     */
    export const PIN_WIRE_COLORS: { [pinName: string]: string } = {
        P0:  "#ef4444", // Red
        P1:  "#f97316", // Orange
        P2:  "#eab308", // Yellow
        P3:  "#84cc16", // Lime
        P4:  "#22c55e", // Green
        P5:  "#10b981", // Emerald
        P6:  "#14b8a6", // Teal
        P7:  "#06b6d4", // Cyan
        P8:  "#0ea5e9", // Sky Blue
        P9:  "#3b82f6", // Blue
        P10: "#6366f1", // Indigo
        P11: "#8b5cf6", // Violet
        P12: "#a855f7", // Purple
        P13: "#d946ef", // Fuchsia
        P14: "#ec4899", // Pink
        P15: "#f43f5e", // Rose
        P16: "#fb923c", // Amber
        P17: "#a3e635", // Chartreuse
        P18: "#2dd4bf", // Aqua
        P19: "#38bdf8", // Light Blue (I2C SCL)
        P20: "#c084fc"  // Lavender (I2C SDA)
    };

    export function getPinWireColor(pinName: string): string {
        return PIN_WIRE_COLORS[pinName] || "#38bdf8";
    }

    export interface WomWirePad {
        /** Label on module for signal pad, e.g. "OUT", "Trig", "Echo", "SCL", "SDA" */
        label: string;
        /** Target signal pin on micro:bit edge connector: "P0".."P20" (GND/3v3 are not drawn) */
        targetPin: string;
        /** Local X coordinate inside the module's <g> container */
        x: number;
        /** Local Y coordinate inside the module's <g> container */
        y: number;
        /** Optional wire color override (defaults to PIN_WIRE_COLORS[targetPin]) */
        color?: string;
    }

    export interface IWomModule {
        readonly moduleType: string;
        readonly displayName: string;
        readonly pinKey: string;
        readonly pins: string[];
        readonly colSpan: 1 | 2;
        readonly rowSpan: 1 | 2;
        readonly element: SVGGElement;
        /** Return signal wire pads in local module coordinates */
        getWirePads(): WomWirePad[];
        /** Called whenever board state updates or dmesg arrives */
        updateState?(): void;
        /** Show or hide keyboard shortcut overlays on this module */
        setKeyboardModeVisible?(visible: boolean): void;
        /** Update visual highlight for an assigned key badge when pressed/released */
        setKeyBadgePressed?(key: string, pressed: boolean): void;
        /** Keyboard control hooks (active only in keyboard mode) */
        onKeyDown?(key: string): void;
        onKeyUp?(key: string): void;
        onKeyTick?(heldKeys: ReadonlySet<string>, dtSec: number, getHoldMs: (key: string) => number): void;
        onKeyboardModeDisabled?(): void;
        /** Clean up resources (e.g. return allocated keys to the pool) */
        dispose?(): void;
    }

    export interface WomKeyBadgeOptions {
        size?: number;
        accentColor?: string;
        hint?: string;
        matchKey?: string;
    }

    export interface WomJoystickKeyBinding {
        slot: 0 | 1;
        up: string;
        down: string;
        left: string;
        right: string;
        labels: { up: string; down: string; left: string; right: string };
    }

    /**
     * Singleton managing the shared keyboard shortcut pool, keyboard mode toggle state,
     * and concurrent multi-key press-and-hold dispatch across WoM simulator modules.
     */
    export class WomKeyboardManager {
        private static instance: WomKeyboardManager | null = null;

        // W, A, S, D are reserved exclusively for the 2nd Rocker (joystick) instance
        private static readonly KEY_POOL: string[] = [
            "Q", "E", "R", "T", "Y", "U", "I", "O", "P",
            "F", "G", "H", "J", "K", "L",
            "Z", "X", "C", "V", "B", "N", "M",
            "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"
        ];

        private inUseKeys: { [key: string]: boolean } = {};
        private joystickSlotInUse: [boolean, boolean] = [false, false];
        private active = false;
        private heldKeys: Set<string> = new Set();
        private keyDownTimestamps: { [key: string]: number } = {};
        private tickAnimId: number | null = null;
        private lastTickTime = 0;
        private listenersAttached = false;

        private constructor() {
            this.ensureListeners();
        }

        public static getInstance(): WomKeyboardManager {
            if (!WomKeyboardManager.instance) {
                WomKeyboardManager.instance = new WomKeyboardManager();
            }
            return WomKeyboardManager.instance;
        }

        /**
         * Allocate the next available key from the shared pool and mark it as in use.
         */
        public assign_key(): string | null {
            for (const k of WomKeyboardManager.KEY_POOL) {
                if (!this.inUseKeys[k]) {
                    this.inUseKeys[k] = true;
                    return k;
                }
            }
            return null;
        }

        /**
         * Return an allocated key back to the shared pool.
         */
        public return_key(key: string | null | undefined): void {
            if (!key) return;
            delete this.inUseKeys[key];
            if (this.heldKeys.has(key)) {
                this.heldKeys.delete(key);
                delete this.keyDownTimestamps[key];
            }
        }

        /**
         * Reserve directional keys for a Rocker (joystick) instance:
         * 1st instance gets Arrow keys, 2nd gets WASD, 3rd+ gets null (no keyboard control).
         */
        public assignJoystickKeys(): WomJoystickKeyBinding | null {
            if (!this.joystickSlotInUse[0]) {
                this.joystickSlotInUse[0] = true;
                return {
                    slot: 0,
                    up: "ArrowUp",
                    down: "ArrowDown",
                    left: "ArrowLeft",
                    right: "ArrowRight",
                    labels: { up: "↑", down: "↓", left: "←", right: "→" }
                };
            }
            if (!this.joystickSlotInUse[1]) {
                this.joystickSlotInUse[1] = true;
                return {
                    slot: 1,
                    up: "W",
                    down: "S",
                    left: "A",
                    right: "D",
                    labels: { up: "W", down: "S", left: "A", right: "D" }
                };
            }
            return null;
        }

        /**
         * Release a Rocker (joystick) key binding slot when the module is removed.
         */
        public returnJoystickKeys(binding: WomJoystickKeyBinding | null | undefined): void {
            if (!binding) return;
            this.joystickSlotInUse[binding.slot] = false;
            for (const k of [binding.up, binding.down, binding.left, binding.right]) {
                if (this.heldKeys.has(k)) {
                    this.heldKeys.delete(k);
                    delete this.keyDownTimestamps[k];
                }
            }
        }

        /**
         * Clear all allocated keys and held-key state (e.g. on simulator restart).
         */
        public resetPool(): void {
            this.inUseKeys = {};
            this.joystickSlotInUse = [false, false];
            this.heldKeys.clear();
            this.keyDownTimestamps = {};
            this.stopTickLoop();
        }

        public isActive(): boolean {
            return this.active;
        }

        public setKeyboardMode(enabled: boolean): void {
            this.ensureListeners();
            if (this.active === enabled) {
                const mgr = WomModuleManager.getActive();
                if (mgr) mgr.updateKeyboardButtonVisual();
                return;
            }
            this.active = enabled;
            if (!enabled) {
                this.releaseAllHeldKeys();
                this.stopTickLoop();
            }
            const mgr = WomModuleManager.getActive();
            if (mgr) {
                mgr.syncKeyboardMode(enabled);
            }
        }

        public toggleKeyboardMode(): void {
            this.setKeyboardMode(!this.active);
        }

        private ensureListeners(): void {
            if (this.listenersAttached || typeof window === "undefined") return;
            this.listenersAttached = true;

            const onKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
            const onKeyUp = (e: KeyboardEvent) => this.handleKeyUp(e);
            const onBlur = () => this.handleWindowBlur();
            const onVisibilityChange = () => {
                if (typeof document !== "undefined" && document.hidden) {
                    this.releaseAllHeldKeys();
                }
            };

            window.addEventListener("keydown", onKeyDown, true);
            window.addEventListener("keyup", onKeyUp, true);
            window.addEventListener("blur", onBlur);
            if (typeof document !== "undefined") {
                document.addEventListener("visibilitychange", onVisibilityChange);
            }

            try {
                if (window.parent && window.parent !== window && window.parent.document) {
                    window.parent.addEventListener("keydown", onKeyDown, true);
                    window.parent.addEventListener("keyup", onKeyUp, true);
                    window.parent.addEventListener("blur", onBlur);
                }
            } catch (_) {
                // Ignore cross-origin parent iframe restrictions
            }
        }

        private normalizeEventKey(e: KeyboardEvent): string | null {
            if (
                e.key === "ArrowUp" ||
                e.key === "ArrowDown" ||
                e.key === "ArrowLeft" ||
                e.key === "ArrowRight"
            ) {
                return e.key;
            }
            if (
                e.code === "ArrowUp" ||
                e.code === "ArrowDown" ||
                e.code === "ArrowLeft" ||
                e.code === "ArrowRight"
            ) {
                return e.code;
            }
            if (e.code) {
                if (/^Key([A-Z])$/.test(e.code)) {
                    return e.code.substring(3);
                }
                if (/^Digit([0-9])$/.test(e.code)) {
                    return e.code.substring(5);
                }
                if (/^Numpad([0-9])$/.test(e.code)) {
                    return e.code.substring(6);
                }
            }
            if (e.key && e.key.length === 1) {
                return e.key.toUpperCase();
            }
            return null;
        }

        private isIgnoredTarget(target: EventTarget | null): boolean {
            if (!target) return false;
            const el = target as any;
            const tag = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
            if (tag === "TEXTAREA" || tag === "SELECT") return true;
            if (tag === "INPUT") {
                const inputType = typeof el.type === "string" ? el.type.toLowerCase() : "text";
                if (
                    inputType !== "range" &&
                    inputType !== "button" &&
                    inputType !== "checkbox" &&
                    inputType !== "radio"
                ) {
                    return true;
                }
            }
            if (el.isContentEditable) return true;
            if (typeof el.closest === "function") {
                if (el.closest(".monaco-editor, [contenteditable='true']")) return true;
            }
            return false;
        }

        private isArrowKey(key: string): boolean {
            return (
                key === "ArrowUp" ||
                key === "ArrowDown" ||
                key === "ArrowLeft" ||
                key === "ArrowRight"
            );
        }

        private isKeyRelevant(key: string): boolean {
            if (this.inUseKeys[key]) return true;
            if (this.joystickSlotInUse[0] && this.isArrowKey(key)) return true;
            if (this.joystickSlotInUse[1] && (key === "W" || key === "A" || key === "S" || key === "D")) return true;
            return false;
        }

        private handleKeyDown(e: KeyboardEvent): void {
            if (!this.active) return;
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (typeof runtime !== "undefined" && runtime && runtime.dead) return;
            if (this.isIgnoredTarget(e.target)) return;

            const key = this.normalizeEventKey(e);
            if (!key) return;

            if (!this.isKeyRelevant(key)) return;
            const mgr = WomModuleManager.getActive();

            e.preventDefault();
            e.stopPropagation();

            if (!this.heldKeys.has(key)) {
                this.heldKeys.add(key);
                this.keyDownTimestamps[key] = performance.now();
                if (mgr) {
                    mgr.setKeyBadgePressed(key, true);
                    mgr.dispatchKeyDown(key);
                }
                this.ensureTickLoop();
            }
        }

        private handleKeyUp(e: KeyboardEvent): void {
            if (!this.active && this.heldKeys.size === 0) return;

            const key = this.normalizeEventKey(e);
            if (!key || !this.heldKeys.has(key)) return;

            this.heldKeys.delete(key);
            delete this.keyDownTimestamps[key];

            const mgr = WomModuleManager.getActive();
            if (mgr) {
                mgr.setKeyBadgePressed(key, false);
                mgr.dispatchKeyUp(key);
            }

            if (this.heldKeys.size === 0) {
                this.stopTickLoop();
            }
        }

        private handleWindowBlur(): void {
            if (!this.active || this.heldKeys.size === 0) return;
            setTimeout(() => {
                let hasFocus = typeof document !== "undefined" && document.hasFocus();
                if (!hasFocus) {
                    try {
                        if (window.parent && window.parent !== window && window.parent.document) {
                            hasFocus = window.parent.document.hasFocus();
                        }
                    } catch (_) {}
                }
                if (!hasFocus) {
                    this.releaseAllHeldKeys();
                }
            }, 0);
        }

        private releaseAllHeldKeys(): void {
            if (this.heldKeys.size === 0) return;
            const keysToRelease = Array.from(this.heldKeys);
            this.heldKeys.clear();
            this.keyDownTimestamps = {};
            this.stopTickLoop();
            const mgr = WomModuleManager.getActive();
            if (mgr) {
                for (const key of keysToRelease) {
                    mgr.setKeyBadgePressed(key, false);
                    mgr.dispatchKeyUp(key);
                }
            }
        }

        private ensureTickLoop(): void {
            if (this.tickAnimId !== null) return;
            this.lastTickTime = performance.now();

            const step = (now: number) => {
                if (!this.active || this.heldKeys.size === 0) {
                    this.tickAnimId = null;
                    return;
                }
                if (typeof runtime !== "undefined" && runtime && runtime.dead) {
                    this.releaseAllHeldKeys();
                    return;
                }
                const dtSec = Math.min(0.1, Math.max(0.001, (now - this.lastTickTime) / 1000));
                this.lastTickTime = now;

                const mgr = WomModuleManager.getActive();
                if (mgr) {
                    const getHoldMs = (k: string) => {
                        const downTime = this.keyDownTimestamps[k];
                        return downTime !== undefined ? now - downTime : 0;
                    };
                    mgr.dispatchKeyTick(this.heldKeys, dtSec, getHoldMs);
                }

                if (this.active && this.heldKeys.size > 0) {
                    this.tickAnimId = requestAnimationFrame(step);
                } else {
                    this.tickAnimId = null;
                }
            };

            this.tickAnimId = requestAnimationFrame(step);
        }

        private stopTickLoop(): void {
            if (this.tickAnimId !== null) {
                cancelAnimationFrame(this.tickAnimId);
                this.tickAnimId = null;
            }
        }
    }

    export type WomModuleFactory = (pins: string[], args: string[]) => IWomModule;
    export type WomDmesgHandler = (b: DalBoard, args: string[]) => void;

    export interface WomI2cHandler {
        onWrite?(b: DalBoard, address: number, buf: RefBuffer, repeat?: boolean): void;
        onRead?(b: DalBoard, address: number, size: number, repeat?: boolean): RefBuffer | undefined;
    }

    /**
     * Port enum decoder for ModuleWorld_Digital.mwDigitalNum (1..10)
     * in libs/Module-World/Module-World.ts
     */
    export function decodeDigitalPort(val: number): string[] {
        const map: { [k: number]: string[] } = {
            1: ["P0", "P1"],
            2: ["P2", "P3"],
            3: ["P3", "P4"],
            4: ["P4", "P5"],
            5: ["P6", "P7"],
            6: ["P8", "P9"],
            7: ["P10", "P11"],
            8: ["P12", "P13"],
            9: ["P14", "P15"],
            10: ["P1", "P10"]
        };
        return map[val] || ["P0", "P1"];
    }

    /**
     * Port enum decoder for ModuleWorld_Analog.mwAnalogNum (1..3)
     */
    export function decodeAnalogPort(val: number): string[] {
        const map: { [k: number]: string[] } = {
            1: ["P0", "P1"],
            2: ["P2", "P3"],
            3: ["P3", "P4"]
        };
        return map[val] || ["P0", "P1"];
    }

    /**
     * Port enum decoder for ModuleWorld_PWM.mwServoNum (1..4)
     * 1: P1, 2: P4, 3: P2, 4: P10
     */
    export function decodeServoPort(val: number): string[] {
        const map: { [k: number]: string[] } = {
            1: ["P1"],
            2: ["P4"],
            3: ["P2"],
            4: ["P10"]
        };
        return map[val] || ["P1"];
    }

    /**
     * Convert a micro:bit pin name ("P0".."P20") to its DAL pin ID (MICROBIT_ID_IO_P0 = 7 .. P20 = 27)
     */
    export function pinNameToId(pinName: string): number {
        const idx = parseInt(pinName.replace(/^P/, ""), 10);
        if (!isNaN(idx) && idx >= 0 && idx <= 20) {
            return DAL.MICROBIT_ID_IO_P0 + idx;
        }
        return -1;
    }

    /**
     * Convert a pin ID or AnalogPin enum to its micro:bit pin name ("P0".."P20")
     */
    export function pinIdToName(pinId: number): string {
        const idx = pinId >= 100 ? pinId - 100 : pinId >= DAL.MICROBIT_ID_IO_P0 ? pinId - DAL.MICROBIT_ID_IO_P0 : pinId;
        return (idx >= 0 && idx <= 20) ? `P${idx}` : "P0";
    }

    export function getPinInstance(pinName: string): Pin | undefined {
        const b = board();
        if (!b || !b.edgeConnectorState) return undefined;
        const id = pinNameToId(pinName);
        return b.edgeConnectorState.getPin(id) || undefined;
    }

    /** Pins shared with micro:bit V2 LED matrix columns/rows and photosensitive sensor */
    export const LED_SHARED_PINS: string[] = ["P3", "P4", "P6", "P7", "P9", "P10"];

    export interface WomModuleOptions {
        moduleType: string;
        displayName: string;
        pins: string[];
        colSpan?: 1 | 2;
        rowSpan?: 1 | 2;
        /** Optional sprite URL, e.g. "sprites/wom_ir.png" */
        sprite?: string;
        /** Custom sprite bounds inside the module cell (defaults to centered automatic layout) */
        spriteBounds?: { x: number; y: number; width: number; height: number };
        /** Which edge of the module the signal wire pad(s) sit on (default: "top") */
        padEdge?: "top" | "bottom" | "left" | "right";
        /** Signal pins that should have wires drawn to the micro:bit (default: [pins[0]]) */
        wiredPins?: string[];
        /** Draw a dark rounded card background behind the module (default: true for 2x1, false for 1x1 sprite) */
        showCardBackground?: boolean;
    }

    /**
     * Universal base class for 1x1, 2x1, and 1x2 WoM simulator modules.
     * Handles sprite rendering, wire pad generation with per-pin colors, status badges,
     * interactive overlays, and pin state synchronization.
     */
    export abstract class WomModuleBase implements IWomModule {
        public readonly moduleType: string;
        public readonly displayName: string;
        public readonly pinKey: string;
        public readonly pins: string[];
        public readonly colSpan: 1 | 2;
        public readonly rowSpan: 1 | 2;
        public readonly element: SVGGElement;

        protected readonly width: number;
        protected readonly height: number;
        protected readonly padEdge: "top" | "bottom" | "left" | "right";
        protected readonly wiredPins: string[];
        protected spriteEl: SVGImageElement | null = null;
        protected overlayGroup: SVGGElement;
        protected statusText: SVGTextElement;
        protected keyOverlayGroup: SVGGElement;
        protected allocatedKeys: string[] = [];
        private keyBadgeRects: { [matchKey: string]: SVGRectElement[] } = {};

        constructor(opts: WomModuleOptions) {
            this.moduleType = opts.moduleType;
            this.displayName = opts.displayName;
            this.pins = opts.pins;
            this.pinKey = WomModuleManager.canonicalPinKey(opts.pins);
            this.colSpan = opts.colSpan || 1;
            this.rowSpan = opts.rowSpan || 1;
            this.padEdge = opts.padEdge || "top";
            this.wiredPins = opts.wiredPins || (opts.pins.length ? [opts.pins[0]] : []);

            this.width = WomModuleManager.getModuleWidth(this.colSpan);
            this.height = WomModuleManager.getModuleHeight(this.rowSpan);

            this.element = <SVGGElement>svg.elt("g", {
                class: `wom-module wom-${this.moduleType}`
            });

            const showBg = opts.showCardBackground !== undefined
                ? opts.showCardBackground
                : (this.colSpan > 1 || !opts.sprite);

            if (showBg) {
                svg.child(this.element, "rect", {
                    x: 0,
                    y: 0,
                    width: this.width,
                    height: this.height,
                    rx: 8,
                    fill: "#1e293b",
                    stroke: "#475569",
                    "stroke-width": 1.5
                });
            }

            if (opts.sprite) {
                const b = opts.spriteBounds || this.getDefaultSpriteBounds();
                this.spriteEl = <SVGImageElement>svg.child(this.element, "image", {
                    x: b.x,
                    y: b.y,
                    width: b.width,
                    height: b.height
                });
                const resolved = WomModuleManager.resolveAssetUrl(opts.sprite);
                this.spriteEl.setAttributeNS("http://www.w3.org/1999/xlink", "href", resolved);
                this.spriteEl.setAttribute("href", resolved);
            }

            this.overlayGroup = <SVGGElement>svg.child(this.element, "g", {
                class: "wom-overlay-layer"
            });

            this.statusText = <SVGTextElement>svg.child(this.element, "text", {
                x: this.width / 2,
                y: this.height - 3,
                "text-anchor": "middle",
                fill: "#64748b",
                "font-family": "monospace, sans-serif",
                "font-size": "10px",
                "font-weight": "bold",
                style: "pointer-events: none; user-select: none;"
            });
            this.setBadgeText();

            this.keyOverlayGroup = <SVGGElement>svg.child(this.element, "g", {
                class: "wom-key-overlay-layer",
                style: `pointer-events: none; user-select: none; display: ${WomKeyboardManager.getInstance().isActive() ? "" : "none"};`
            });
        }

        private getDefaultSpriteBounds(): { x: number; y: number; width: number; height: number } {
            if (this.colSpan === 2 && this.rowSpan === 1) {
                return { x: 8, y: 6, width: 156, height: 108 };
            }
            if (this.colSpan === 1 && this.rowSpan === 2) {
                return { x: 6, y: 6, width: 136, height: 286 };
            }
            return { x: 6, y: 4, width: 136, height: 136 };
        }

        /** Update the module's bottom label badge */
        protected setBadgeText(status?: string, color: string = "#64748b"): void {
            if (!this.statusText) return;
            const portStr = this.pins.join("");
            this.statusText.textContent = status
                ? `${this.displayName} (${portStr}): ${status}`
                : `${this.displayName} (${portStr})`;
            this.statusText.setAttribute("fill", color);
        }

        /** Add a semi-transparent colored circle indicator over the module */
        protected addCircleOverlay(
            cx: number = this.width / 2,
            cy: number = (this.height - 12) / 2,
            r: number = 46,
            fill: string = "#ef4444",
            fillOpacity: number = 0.4
        ): SVGCircleElement {
            return <SVGCircleElement>svg.child(this.overlayGroup, "circle", {
                cx,
                cy,
                r,
                fill,
                "fill-opacity": fillOpacity,
                stroke: fill,
                "stroke-opacity": Math.min(1, fillOpacity + 0.25),
                "stroke-width": 1.5,
                opacity: 0,
                style: "pointer-events: none; transition: opacity 0.12s ease;"
            });
        }

        /** Add a rotatable/draggable SVG vector part overlay (e.g., rotor or joystick stick) */
        protected addSvgOverlay(
            href: string,
            x: number,
            y: number,
            width: number,
            height: number
        ): { group: SVGGElement; image: SVGImageElement } {
            const group = <SVGGElement>svg.child(this.overlayGroup, "g", {
                transform: `translate(${x}, ${y})`
            });
            const image = <SVGImageElement>svg.child(group, "image", {
                x: 0,
                y: 0,
                width,
                height
            });
            const resolved = WomModuleManager.resolveAssetUrl(href);
            image.setAttributeNS("http://www.w3.org/1999/xlink", "href", resolved);
            image.setAttribute("href", resolved);
            return { group, image };
        }

        /** Resolve an asset URL to relative "sprites/..." format */
        public resolveAssetUrl(url: string): string {
            return WomModuleManager.resolveAssetUrl(url);
        }

        /** Set href on an SVG image element with normalized URL resolution */
        public setImageHref(image: SVGImageElement, url: string): void {
            const resolved = WomModuleManager.resolveAssetUrl(url);
            image.setAttributeNS("http://www.w3.org/1999/xlink", "href", resolved);
            image.setAttribute("href", resolved);
        }

        /** Update the main background sprite href with normalized URL resolution */
        public setSpriteHref(url: string): void {
            if (!this.spriteEl) return;
            this.setImageHref(this.spriteEl, url);
        }

        /**
         * Add an HTML control container inside a <foreignObject> that automatically
         * stops pointer/mouse/touch event propagation so sliders/inputs work smoothly.
         */
        protected addControlForeignObject(
            x: number,
            y: number,
            width: number,
            height: number
        ): { fo: SVGForeignObjectElement; container: HTMLDivElement } {
            const fo = <SVGForeignObjectElement>svg.child(this.overlayGroup, "foreignObject", {
                x,
                y,
                width,
                height
            });
            const container = document.createElement("div");
            container.style.cssText =
                "color:#f8fafc;font-family:sans-serif;font-size:11px;display:flex;flex-direction:column;gap:4px;padding:2px;user-select:none;";
            const stopProp = (e: Event) => e.stopPropagation();
            ["pointerdown", "mousedown", "touchstart"].forEach(ev =>
                container.addEventListener(ev, stopProp)
            );
            fo.appendChild(container);
            return { fo, container };
        }

        /** Bind mouse/pointer hover events on the module */
        protected bindHover(onChange: (hovering: boolean) => void): void {
            this.element.style.cursor = "pointer";
            let isHovering = false;
            const handle = (next: boolean) => {
                if (isHovering === next) return;
                isHovering = next;
                onChange(next);
                if (typeof runtime !== "undefined" && runtime) {
                    runtime.queueDisplayUpdate();
                }
            };
            this.element.addEventListener("mouseenter", () => handle(true));
            this.element.addEventListener("mouseleave", () => handle(false));
            this.element.addEventListener("pointerenter", () => handle(true));
            this.element.addEventListener("pointerleave", () => handle(false));
        }

        /** Bind press-and-hold events on the module or a specific sub-element */
        protected bindPress(
            target: SVGElement | HTMLElement = this.element,
            onChange: (pressed: boolean) => void
        ): void {
            target.style.cursor = "pointer";
            let isPressed = false;
            const handle = (next: boolean) => {
                if (isPressed === next) return;
                isPressed = next;
                onChange(next);
                if (typeof runtime !== "undefined" && runtime) {
                    runtime.queueDisplayUpdate();
                }
            };
            target.addEventListener("pointerdown", (e) => {
                e.stopPropagation();
                handle(true);
            });
            target.addEventListener("pointerup", () => handle(false));
            target.addEventListener("pointerleave", () => handle(false));
            target.addEventListener("mousedown", (e) => {
                e.stopPropagation();
                handle(true);
            });
            target.addEventListener("mouseup", () => handle(false));
            target.addEventListener("mouseleave", () => handle(false));
        }

        /** Set simulated digital input value (0 or 1) on a pin, immune to pins.setPull overwrites */
        protected setDigitalInput(pinName: string, value: number): void {
            const pin = getPinInstance(pinName);
            if (!pin) return;
            (pin as any).womDigitalValue = value;
            pin.value = value > 0 ? 1023 : 0;
        }

        /** Set simulated analog input value (0..1023) on a pin */
        protected setAnalogInput(pinName: string, value: number): void {
            const pin = getPinInstance(pinName);
            if (!pin) return;
            const clamped = Math.max(0, Math.min(1023, Math.round(value)));
            (pin as any).womAnalogValue = clamped;
            pin.value = clamped;
        }

        /** Set simulated pulseIn duration in microseconds on a pin (e.g. distanceCm * 58 for Ultrasonic) */
        protected setPulseMicros(pinName: string, micros: number): void {
            const pin = getPinInstance(pinName);
            if (!pin) return;
            (pin as any).womPulseMicros = Math.max(0, Math.round(micros));
        }

        /**
         * Automatically generates signal wire pads (excluding GND and 3v3) along `padEdge`,
         * each colored with its pin's unique color from PIN_WIRE_COLORS.
         * Subclasses may override this if custom pad coordinates are desired.
         */
        public getWirePads(): WomWirePad[] {
            const count = this.wiredPins.length;
            return this.wiredPins.map((pinName, idx) => {
                const offset = (idx - (count - 1) / 2) * 12;
                let x = this.width / 2 + offset;
                let y = 26;
                if (this.padEdge === "bottom") {
                    x = this.width / 2 + offset;
                    y = this.height - 24;
                } else if (this.padEdge === "left") {
                    x = 24;
                    y = this.height / 2 + offset;
                } else if (this.padEdge === "right") {
                    x = this.width - 24;
                    y = this.height / 2 + offset;
                }
                return {
                    label: pinName,
                    targetPin: pinName,
                    x,
                    y,
                    color: getPinWireColor(pinName)
                };
            });
        }

        /** Request an available key from the shared keyboard manager pool */
        protected requestKey(): string | null {
            const key = WomKeyboardManager.getInstance().assign_key();
            if (key) {
                this.allocatedKeys.push(key);
            }
            return key;
        }

        /** Render a white rounded-square keyboard shortcut badge in the module's key overlay layer */
        protected addKeyBadge(
            cx: number,
            cy: number,
            keySymbol: string | null,
            opts?: WomKeyBadgeOptions
        ): SVGGElement | null {
            if (!keySymbol || !this.keyOverlayGroup) return null;
            const size = opts && opts.size ? opts.size : (opts && opts.hint ? 22 : 20);
            const half = size / 2;
            const matchKey = (opts && opts.matchKey) || keySymbol;

            const g = <SVGGElement>svg.child(this.keyOverlayGroup, "g", {
                class: "wom-key-badge",
                transform: `translate(${cx}, ${cy})`,
                style: "pointer-events: none; user-select: none;"
            });

            const rect = <SVGRectElement>svg.child(g, "rect", {
                x: -half,
                y: -half,
                width: size,
                height: size,
                rx: 4,
                ry: 4,
                fill: "#ffffff",
                stroke: "#475569",
                "stroke-width": 1.6,
                style: "filter: drop-shadow(0px 1px 2px rgba(0,0,0,0.45));"
            });

            if (!this.keyBadgeRects[matchKey]) {
                this.keyBadgeRects[matchKey] = [];
            }
            this.keyBadgeRects[matchKey].push(rect);

            if (opts && opts.accentColor) {
                svg.child(g, "rect", {
                    x: -half + 2.5,
                    y: half - 3.6,
                    width: size - 5,
                    height: 2.2,
                    rx: 1,
                    fill: opts.accentColor
                });
            }

            const hasHint = !!(opts && opts.hint);
            const hasAccent = !!(opts && opts.accentColor);
            const isArrow = keySymbol === "↑" || keySymbol === "↓" || keySymbol === "←" || keySymbol === "→";

            const text = <SVGTextElement>svg.child(g, "text", {
                x: hasHint ? -1.5 : 0,
                y: hasAccent ? 2.5 : hasHint ? 4.5 : 4,
                "text-anchor": "middle",
                fill: "#1e293b",
                "font-family": "monospace, sans-serif",
                "font-size": isArrow ? "12.5px" : (keySymbol.length > 1 ? "9.5px" : "11.5px"),
                "font-weight": "bold"
            });
            text.textContent = keySymbol;

            if (hasHint) {
                const hintText = <SVGTextElement>svg.child(g, "text", {
                    x: half - 4.5,
                    y: -half + 7.5,
                    "text-anchor": "middle",
                    fill: "#64748b",
                    "font-family": "monospace, sans-serif",
                    "font-size": "9px",
                    "font-weight": "bold"
                });
                hintText.textContent = opts!.hint!;
            }

            if (this.keyOverlayGroup.parentNode === this.element) {
                this.element.appendChild(this.keyOverlayGroup);
            }
            return g;
        }

        /** Toggle visibility of keyboard shortcut overlays on this module */
        public setKeyboardModeVisible(visible: boolean): void {
            if (!this.keyOverlayGroup) return;
            this.keyOverlayGroup.style.display = visible ? "" : "none";
            if (!visible) {
                for (const k of Object.keys(this.keyBadgeRects)) {
                    for (const rect of this.keyBadgeRects[k]) {
                        rect.setAttribute("fill", "#ffffff");
                        rect.setAttribute("stroke", "#475569");
                    }
                }
            }
        }

        /** Visually highlight or unhighlight a key badge matching `key` */
        public setKeyBadgePressed(key: string, pressed: boolean): void {
            const rects = this.keyBadgeRects[key];
            if (!rects) return;
            for (const rect of rects) {
                rect.setAttribute("fill", pressed ? "#dcfce7" : "#ffffff");
                rect.setAttribute("stroke", pressed ? "#16a34a" : "#475569");
            }
        }

        public onKeyDown(key: string): void {
            // Optional hook for subclasses
        }

        public onKeyUp(key: string): void {
            // Optional hook for subclasses
        }

        public onKeyTick(heldKeys: ReadonlySet<string>, dtSec: number, getHoldMs: (key: string) => number): void {
            // Optional hook for subclasses
        }

        public onKeyboardModeDisabled(): void {
            // Optional hook for subclasses
        }

        /** Return all allocated keys back to the shared pool */
        public dispose(): void {
            const km = WomKeyboardManager.getInstance();
            for (const key of this.allocatedKeys) {
                km.return_key(key);
            }
            this.allocatedKeys = [];
        }

        public updateState(): void {
            // Optional hook for subclasses
        }
    }

    export class WomModuleManager {
        private static factories: { [moduleType: string]: WomModuleFactory } = {};
        private static dmesgHandlers: { [moduleType: string]: WomDmesgHandler } = {};
        private static i2cHandlers: { [address: number]: WomI2cHandler } = {};

        public static registerFactory(
            moduleType: string,
            factory: WomModuleFactory,
            dmesgHandler?: WomDmesgHandler
        ) {
            WomModuleManager.factories[moduleType] = factory;
            if (dmesgHandler) {
                WomModuleManager.dmesgHandlers[moduleType] = dmesgHandler;
            }
        }

        public static registerI2cHandler(addresses: number[], handler: WomI2cHandler) {
            for (const addr of addresses) {
                WomModuleManager.i2cHandlers[addr] = handler;
            }
        }

        /**
         * Resolves a sprite or vector overlay URL so it works in both local dev server
         * (where simulator runs at /sim/simulator.html) and static production deployments
         * like GitHub Pages (where simulator runs at /<route>/simulator.html).
         *
         * Absolute paths like "/sim/sprites/..." incorrectly resolve against the domain root
         * on GitHub Pages (e.g. https://user.github.io/sim/sprites/...) causing 404s.
         * Relative paths ("sprites/...") resolve seamlessly relative to simulator.html
         * in all environments.
         */
        public static resolveAssetUrl(url: string): string {
            if (!url) return url;
            if (url.startsWith("/sim/")) {
                return url.substring(5);
            }
            if (url.startsWith("/")) {
                return url.substring(1);
            }
            return url;
        }

        /**
         * Default LED state before led.enable is called.
         * micro:bit V2 hardware enables the LED screen by default (true).
         * If false, LED conflict is only flagged when photosensitive or LED showing modes are active.
         */
        public static defaultLedState: boolean = true;

        public static isLedShowing(ledState?: LedMatrixState): boolean {
            if (!ledState) return false;
            if (ledState.disabled === true) return false;
            if ((ledState as any)._hasActiveDisplay) return true;
            if (ledState.image && ledState.image.data) {
                for (let i = 0; i < ledState.image.data.length; i++) {
                    if (ledState.image.data[i] > 0) return true;
                }
            }
            if (
                ledState.animationQ &&
                (ledState.animationQ as any).queue &&
                (ledState.animationQ as any).queue.length > 0
            ) {
                return true;
            }
            return false;
        }

        public static isPhotosensitiveActive(lightState?: LightSensorState): boolean {
            return !!(lightState && lightState.usesLightLevel);
        }

        public static isLedConflictActive(b?: DalBoard): boolean {
            const boardInst = b || board();
            if (!boardInst || !boardInst.ledMatrixState) return false;

            const ledState = boardInst.ledMatrixState;
            const lightState = boardInst.lightSensorState;

            const isPhotosensitive = WomModuleManager.isPhotosensitiveActive(lightState);
            const isShowing = WomModuleManager.isLedShowing(ledState);

            // If led.enable(false) was explicitly called:
            if (ledState.disabled === true) {
                return isPhotosensitive || isShowing;
            }

            // If led.enable(true) was explicitly called:
            if (ledState.disabled === false) {
                return true;
            }

            // Default state (before any call to led.enable):
            if (WomModuleManager.defaultLedState) {
                return true;
            } else {
                return isPhotosensitive || isShowing;
            }
        }

        private static activeManager: WomModuleManager | null = null;

        /**
         * Initialize WoM support on a DalBoard instance.
         * Called from DalBoard.initAsync(this) in sim/dalboard.ts.
         */
        public static initBoard(b: DalBoard): WomModuleManager {
            WomModuleManager.installHooks();
            if (typeof pxsim !== "undefined" && pxsim.pins) {
                (pxsim.pins as any).edgeConnectorSoundDisabled = false;
            }
            let mgr = (b as any).womManager as WomModuleManager;
            if (WomModuleManager.activeManager && WomModuleManager.activeManager !== mgr) {
                WomModuleManager.activeManager.clearAllModules();
            }
            if (!mgr) {
                mgr = new WomModuleManager(b);
                (b as any).womManager = mgr;
                b.updateSubscribers.push(() => mgr.updateAllModules());
            } else {
                mgr.clearAllModules();
                mgr.boardInstance = b;
                mgr.rootGroup = null;
                mgr.speakerGroup = null;
                mgr.keyboardBtnGroup = null;
                mgr.keyboardBtnRect = null;
                mgr.keyboardBtnFrame = null;
                mgr.keyboardBtnKeys = [];
                if ((b as any).hasAudioHeadphone) mgr.audioPinConfigured = true;
            }
            WomModuleManager.activeManager = mgr;
            WomKeyboardManager.getInstance().resetPool();
            WomKeyboardManager.getInstance().setKeyboardMode(false);
            mgr.ensureContainers();
            mgr.renderKeyboardModeButton();
            mgr.updateAudioSpeakerIcon();
            mgr.updateViewBox();
            return mgr;
        }

        public static getActive(): WomModuleManager | undefined {
            if (typeof board === "function") {
                const b = board();
                if (b && (b as any).womManager) {
                    return (b as any).womManager as WomModuleManager;
                }
            }
            return WomModuleManager.activeManager || undefined;
        }

        public static get(b?: DalBoard): WomModuleManager | undefined {
            const target = b || board();
            if (!target) return undefined;
            if (!(target as any).womManager) {
                return WomModuleManager.initBoard(target);
            }
            return (target as any).womManager;
        }

        /**
         * Install runtime hooks on pxsim.control and pxsim.pins without modifying sim/state/* files.
         * Uses `_womHook` markers on the wrapped functions so hooks survive script load order.
         */
        public static installHooks() {
            if (typeof pxsim === "undefined") return;

            // 1. Hook pxsim.control.dmesg
            if (pxsim.control && (!(pxsim.control as any).dmesg || !(pxsim.control as any).dmesg._womHook)) {
                const origDmesg = (pxsim.control as any).dmesg;
                const hookedDmesg = function (msg: string) {
                    if (msg && msg.indexOf("wom:") === 0) {
                        WomModuleManager.handleDmesg(msg);
                        return;
                    }
                    if (origDmesg) {
                        origDmesg.call(pxsim.control, msg);
                    }
                };
                (hookedDmesg as any)._womHook = true;
                (pxsim.control as any).dmesg = hookedDmesg;
            }

            // 2. Hook pxsim.pins.digitalReadPin (checks pin.womDigitalValue first)
            if (pxsim.pins && (!(pxsim.pins as any).digitalReadPin || !(pxsim.pins as any).digitalReadPin._womHook)) {
                const origDigitalRead = pxsim.pins.digitalReadPin;
                const hookedDigitalRead = function (pinId: number): number {
                    const pin = getPin(pinId);
                    if (pin && (pin as any).womDigitalValue !== undefined) {
                        pin.mode = PinFlags.Digital | PinFlags.Input;
                        return (pin as any).womDigitalValue;
                    }
                    return origDigitalRead ? origDigitalRead.call(pxsim.pins, pinId) : 0;
                };
                (hookedDigitalRead as any)._womHook = true;
                pxsim.pins.digitalReadPin = hookedDigitalRead;
            }

            // 3. Hook pxsim.pins.analogReadPin (checks pin.womAnalogValue first)
            if (pxsim.pins && (!(pxsim.pins as any).analogReadPin || !(pxsim.pins as any).analogReadPin._womHook)) {
                const origAnalogRead = pxsim.pins.analogReadPin;
                const hookedAnalogRead = function (pinId: number): number {
                    const pin = getPin(pinId);
                    if (pin && (pin as any).womAnalogValue !== undefined) {
                        pin.mode = PinFlags.Analog | PinFlags.Input;
                        return (pin as any).womAnalogValue;
                    }
                    return origAnalogRead ? origAnalogRead.call(pxsim.pins, pinId) : 0;
                };
                (hookedAnalogRead as any)._womHook = true;
                pxsim.pins.analogReadPin = hookedAnalogRead;
            }

            // 4. Hook pxsim.pins.pulseIn (checks pin.womPulseMicros first)
            if (pxsim.pins && (!(pxsim.pins as any).pulseIn || !(pxsim.pins as any).pulseIn._womHook)) {
                const origPulseIn = pxsim.pins.pulseIn;
                const hookedPulseIn = function (name: number, value: number, maxDuration: number): number {
                    const pin = getPin(name);
                    if (pin && (pin as any).womPulseMicros !== undefined) {
                        return (pin as any).womPulseMicros;
                    }
                    return origPulseIn ? origPulseIn.call(pxsim.pins, name, value, maxDuration) : 0;
                };
                (hookedPulseIn as any)._womHook = true;
                pxsim.pins.pulseIn = hookedPulseIn;
            }

            // 5. Hook pxsim.pins.servoSetPulse (stores pin.womServoPulse and queues display update)
            if (pxsim.pins && (!(pxsim.pins as any).servoSetPulse || !(pxsim.pins as any).servoSetPulse._womHook)) {
                const origServoSetPulse = pxsim.pins.servoSetPulse;
                const hookedServoSetPulse = function (pinId: number, micros: number) {
                    const pin = getPin(pinId);
                    if (pin) {
                        (pin as any).womServoPulse = micros;
                        if (typeof runtime !== "undefined" && runtime) {
                            runtime.queueDisplayUpdate();
                        }
                    }
                    if (origServoSetPulse) {
                        origServoSetPulse.call(pxsim.pins, pinId, micros);
                    }
                };
                (hookedServoSetPulse as any)._womHook = true;
                pxsim.pins.servoSetPulse = hookedServoSetPulse;
            }

            // 6. Hook pxsim.pins.i2cWriteBuffer & i2cReadBuffer
            if (pxsim.pins && (!(pxsim.pins as any).i2cWriteBuffer || !(pxsim.pins as any).i2cWriteBuffer._womHook)) {
                const origI2cWrite = pxsim.pins.i2cWriteBuffer;
                const hookedI2cWrite = function (address: number, buf: RefBuffer, repeat?: boolean) {
                    const handler = WomModuleManager.i2cHandlers[address];
                    const b = board();
                    if (handler && handler.onWrite && b) {
                        handler.onWrite(b, address, buf, repeat);
                    }
                    if (origI2cWrite) {
                        origI2cWrite.call(pxsim.pins, address, buf, repeat);
                    }
                };
                (hookedI2cWrite as any)._womHook = true;
                pxsim.pins.i2cWriteBuffer = hookedI2cWrite;
            }

            if (pxsim.pins && (!(pxsim.pins as any).i2cReadBuffer || !(pxsim.pins as any).i2cReadBuffer._womHook)) {
                const origI2cRead = pxsim.pins.i2cReadBuffer;
                const hookedI2cRead = function (address: number, size: number, repeat?: boolean): RefBuffer {
                    const handler = WomModuleManager.i2cHandlers[address];
                    const b = board();
                    if (handler && handler.onRead && b) {
                        const res = handler.onRead(b, address, size, repeat);
                        if (res) return res;
                    }
                    return origI2cRead ? origI2cRead.call(pxsim.pins, address, size, repeat) : pxsim.pins.createBuffer(size);
                };
                (hookedI2cRead as any)._womHook = true;
                pxsim.pins.i2cReadBuffer = hookedI2cRead;
            }

            // 7. Hook pxsim.pins.setAudioPinEnabled
            if (pxsim.pins && (!(pxsim.pins as any).setAudioPinEnabled || !(pxsim.pins as any).setAudioPinEnabled._womHook)) {
                const hookedSetAudioPinEnabled = function (enabled: boolean) {
                    (pxsim.pins as any).edgeConnectorSoundDisabled = !enabled;
                    const mgr = WomModuleManager.get();
                    if (mgr) mgr.setAudioPinEnabled(!!enabled);
                };
                (hookedSetAudioPinEnabled as any)._womHook = true;
                pxsim.pins.setAudioPinEnabled = hookedSetAudioPinEnabled;
            }

            // 8. Hook pxsim.pins.setAudioPin
            if (pxsim.pins && (!(pxsim.pins as any).setAudioPin || !(pxsim.pins as any).setAudioPin._womHook)) {
                const origSetAudioPin = pxsim.pins.setAudioPin;
                const hookedSetAudioPin = function (pinId: number) {
                    if (origSetAudioPin) origSetAudioPin.call(pxsim.pins, pinId);
                    const mgr = WomModuleManager.get();
                    if (mgr) mgr.setAudioPin(pinId);
                };
                (hookedSetAudioPin as any)._womHook = true;
                pxsim.pins.setAudioPin = hookedSetAudioPin;
            }

            // 9. Hook pxsim.pins.analogPitch
            if (pxsim.pins && (!(pxsim.pins as any).analogPitch || !(pxsim.pins as any).analogPitch._womHook)) {
                const origAnalogPitch = pxsim.pins.analogPitch;
                const hookedAnalogPitch = function (frequency: number, ms: number) {
                    const mgr = WomModuleManager.get();
                    if (mgr) mgr.onAudioPitchTriggered();
                    if (origAnalogPitch) origAnalogPitch.call(pxsim.pins, frequency, ms);
                };
                (hookedAnalogPitch as any)._womHook = true;
                pxsim.pins.analogPitch = hookedAnalogPitch;
            }
        }

        public static handleDmesg(msg: string) {
            const b = board();
            if (!b) return;
            const mgr = WomModuleManager.get(b);
            if (!mgr) return;

            // Format: "wom:<moduleType>:<arg0>:<arg1>..."
            const parts = msg.split(":");
            const moduleType = parts[1];
            const args = parts.slice(2);

            const customHandler = WomModuleManager.dmesgHandlers[moduleType];
            if (customHandler) {
                customHandler(b, args);
                return;
            }

            // Default handler: decode first argument as mwDigitalNum port (1..10) or comma-separated pin list
            const firstArg = args[0] || "1";
            let pins: string[];
            if (firstArg.indexOf("P") === 0) {
                pins = firstArg.split(",");
            } else {
                const portVal = parseInt(firstArg, 10) || 1;
                pins = decodeDigitalPort(portVal);
            }
            mgr.ensureModule(moduleType, pins, args);
        }

        private rootGroup: SVGGElement | null = null;
        private wiresGroup: SVGGElement | null = null;
        private modulesGroup: SVGGElement | null = null;
        private warningGroup: SVGGElement | null = null;
        private speakerGroup: SVGGElement | null = null;
        private keyboardBtnGroup: SVGGElement | null = null;
        private keyboardBtnRect: SVGRectElement | null = null;
        private keyboardBtnFrame: SVGRectElement | null = null;
        private keyboardBtnKeys: SVGRectElement[] = [];

        /** Canonical pinKey (e.g. "P0,P1") -> spawned module */
        private modulesByPinKey: { [pinKey: string]: IWomModule } = {};
        /** Canonical pinKey -> wire container group */
        private wiresByPinKey: { [pinKey: string]: SVGGElement } = {};
        /** Canonical pinKey -> occupied grid slot */
        private moduleSlotByPinKey: { [pinKey: string]: { row: number; col: number; colSpan: 1 | 2; rowSpan: 1 | 2 } } = {};
        /** Individual pin name (e.g. "P0") -> spawned module owning that pin */
        private pinOwner: { [pinName: string]: IWomModule } = {};
        /** 2D occupancy grid: occupied[row][col] */
        private occupied: boolean[][] = [];
        private warningsShown: { [msg: string]: boolean } = {};
        private lastPostedHeight = 408;

        /** Audio pin tracking (speaker icon + conflict check) */
        private audioPinConfigured: boolean = false;
        private audioPinEnabled: boolean = true;
        private currentAudioPin: string = "P0";
        private soundWarningElement: SVGGElement | null = null;
        private soundWarningMsg: string | null = null;

        public static readonly GRID_COLS = 3;
        public static readonly CELL_W = 148;
        public static readonly CELL_H = 148;
        public static readonly GAP_X = 16;
        public static readonly GAP_Y = 20;
        public static readonly START_X = 12;
        public static readonly START_Y = 450;

        constructor(private boardInstance?: DalBoard) {
            WomModuleManager.installHooks();
            const b = boardInstance || board();
            if (b) {
                const vh = (b as any).viewHost;
                if ((b as any).hasAudioHeadphone || (vh && vh.opts && vh.opts.partsList && vh.opts.partsList.indexOf("headphone") !== -1)) {
                    this.audioPinConfigured = true;
                }
            }
        }

        /** Compute pixel width for a given colSpan (1 -> 148, 2 -> 312) */
        public static getModuleWidth(colSpan: 1 | 2): number {
            return colSpan * WomModuleManager.CELL_W + (colSpan - 1) * WomModuleManager.GAP_X;
        }

        /** Compute pixel height for a given rowSpan (1 -> 148, 2 -> 312) */
        public static getModuleHeight(rowSpan: 1 | 2): number {
            return rowSpan * WomModuleManager.CELL_H + (rowSpan - 1) * WomModuleManager.GAP_Y;
        }

        public static canonicalPinKey(pins: string[]): string {
            return pins.slice().sort().join(",");
        }

        private getBoardView(): BoardView | undefined {
            const b = this.boardInstance || board();
            if (!b) return undefined;
            if ((b as any).boardView) return (b as any).boardView;
            if (b.viewHost && (b.viewHost as any).boardView) {
                return (b.viewHost as any).boardView;
            }
            return undefined;
        }

        private ensureContainers(): boolean {
            const b = this.boardInstance || board();
            if (!b || !b.view) return false;
            const svgEl = b.view;

            if (!this.rootGroup || !svgEl.contains(this.rootGroup)) {
                this.rootGroup = <SVGGElement>svg.child(svgEl, "g", { class: "wom-board-area" });
                this.wiresGroup = <SVGGElement>svg.child(this.rootGroup, "g", { class: "wom-wires-layer" });
                this.modulesGroup = <SVGGElement>svg.child(this.rootGroup, "g", { class: "wom-modules-layer" });
                this.warningGroup = <SVGGElement>svg.child(this.rootGroup, "g", { class: "wom-warning-layer" });
            }
            if (!this.speakerGroup || !svgEl.contains(this.speakerGroup)) {
                this.speakerGroup = <SVGGElement>svg.child(svgEl, "g", { class: "wom-speaker-layer" });
            }
            if (!this.keyboardBtnGroup || !svgEl.contains(this.keyboardBtnGroup)) {
                this.renderKeyboardModeButton();
            }
            return true;
        }

        public renderKeyboardModeButton(): void {
            const b = this.boardInstance || board();
            if (!b || !b.view) return;
            const svgEl = b.view;

            if (this.keyboardBtnGroup && svgEl.contains(this.keyboardBtnGroup)) {
                svgEl.appendChild(this.keyboardBtnGroup);
                this.updateKeyboardButtonVisual();
                return;
            }

            const g = <SVGGElement>svg.child(svgEl, "g", {
                class: "wom-keyboard-toggle-btn",
                transform: "translate(14, 413)",
                role: "button",
                tabindex: "0",
                style: "cursor: pointer; pointer-events: auto; user-select: none;"
            });
            const titleEl = <SVGTitleElement>svg.child(g, "title", {});
            titleEl.textContent = "Keyboard control mode";

            const btnRect = <SVGRectElement>svg.child(g, "rect", {
                x: 0,
                y: 0,
                width: 26,
                height: 26,
                rx: 5,
                ry: 5,
                fill: "#e2e8f0",
                stroke: "#64748b",
                "stroke-width": 1.5
            });

            // Keyboard outer frame inside 26x26 button
            const frame = <SVGRectElement>svg.child(g, "rect", {
                x: 4,
                y: 7,
                width: 18,
                height: 12,
                rx: 2,
                ry: 2,
                fill: "#475569",
                style: "pointer-events: none;"
            });

            const keys: SVGRectElement[] = [];
            // Top key row (5 keys centered horizontally inside 4..22)
            for (const kx of [6, 9, 12, 15, 18]) {
                keys.push(<SVGRectElement>svg.child(g, "rect", {
                    x: kx,
                    y: 9.5,
                    width: 2,
                    height: 2,
                    rx: 0.4,
                    fill: "#e2e8f0",
                    style: "pointer-events: none;"
                }));
            }
            // Middle key row (4 keys centered horizontally inside 4..22)
            for (const kx of [6.5, 10, 13.5, 17]) {
                keys.push(<SVGRectElement>svg.child(g, "rect", {
                    x: kx,
                    y: 12.5,
                    width: 2.5,
                    height: 2,
                    rx: 0.4,
                    fill: "#e2e8f0",
                    style: "pointer-events: none;"
                }));
            }
            // Spacebar
            keys.push(<SVGRectElement>svg.child(g, "rect", {
                x: 8.5,
                y: 15.5,
                width: 9,
                height: 1.8,
                rx: 0.5,
                fill: "#e2e8f0",
                style: "pointer-events: none;"
            }));

            const activateToggle = () => {
                if (typeof document !== "undefined" && document.activeElement && (document.activeElement as HTMLElement).blur) {
                    try {
                        (document.activeElement as HTMLElement).blur();
                    } catch (_) {}
                }
                if (typeof window !== "undefined" && window.focus) {
                    try {
                        window.focus();
                    } catch (_) {}
                }
                WomKeyboardManager.getInstance().toggleKeyboardMode();
            };

            g.addEventListener("pointerdown", (e) => {
                e.stopPropagation();
            });
            g.addEventListener("mousedown", (e) => {
                e.stopPropagation();
            });
            g.addEventListener("click", (e) => {
                e.stopPropagation();
                activateToggle();
            });
            g.addEventListener("keydown", (e: KeyboardEvent) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    activateToggle();
                }
            });

            this.keyboardBtnGroup = g;
            this.keyboardBtnRect = btnRect;
            this.keyboardBtnFrame = frame;
            this.keyboardBtnKeys = keys;
            this.updateKeyboardButtonVisual();
        }

        public updateKeyboardButtonVisual(): void {
            if (!this.keyboardBtnRect || !this.keyboardBtnFrame) return;
            const active = WomKeyboardManager.getInstance().isActive();
            if (active) {
                this.keyboardBtnRect.setAttribute("fill", "#22c55e");
                this.keyboardBtnRect.setAttribute("stroke", "#15803d");
                this.keyboardBtnRect.setAttribute("stroke-width", "1.8");
                this.keyboardBtnRect.setAttribute("style", "filter: drop-shadow(0px 0px 4px rgba(34, 197, 94, 0.75));");
                this.keyboardBtnFrame.setAttribute("fill", "#ffffff");
                for (const k of this.keyboardBtnKeys) {
                    k.setAttribute("fill", "#15803d");
                }
            } else {
                this.keyboardBtnRect.setAttribute("fill", "#e2e8f0");
                this.keyboardBtnRect.setAttribute("stroke", "#64748b");
                this.keyboardBtnRect.setAttribute("stroke-width", "1.5");
                this.keyboardBtnRect.removeAttribute("style");
                this.keyboardBtnFrame.setAttribute("fill", "#475569");
                for (const k of this.keyboardBtnKeys) {
                    k.setAttribute("fill", "#e2e8f0");
                }
            }
        }

        /**
         * Retrieve an already-spawned module by its pins, or spawn a new one.
         * Enforces strict pin-set ownership and shows a warning on cross-module pin conflicts.
         */
        public ensureModule<T extends IWomModule = IWomModule>(
            moduleType: string,
            pins: string[],
            args: string[] = []
        ): T | null {
            if (!this.ensureContainers()) return null;

            const pinKey = WomModuleManager.canonicalPinKey(pins);

            // 1. Exact pin-set match: reuse if same moduleType, otherwise warn conflict
            const existingExact = this.modulesByPinKey[pinKey];
            if (existingExact) {
                if (existingExact.moduleType === moduleType) {
                    if (existingExact.updateState) existingExact.updateState();
                    return existingExact as T;
                } else {
                    this.showPinConflictWarning(moduleType, pins, existingExact);
                    return null;
                }
            }

            // 2. Partial pin overlap check across all individual pins
            for (const pin of pins) {
                const owner = this.pinOwner[pin];
                if (owner) {
                    this.showPinConflictWarning(moduleType, pins, owner, pin);
                    return null;
                }
            }

            // 2b. Check audio / sound pin conflict (orange warning banner, similar to led enable: false)
            if (this.isAudioPinConflictActive(pins)) {
                this.showSoundPinConflictWarning(moduleType, pins, this.currentAudioPin);
            }

            // 2c. Check LED matrix shared pin conflict (orange warning banner)
            const ledConflictPins = pins.filter(p => LED_SHARED_PINS.indexOf(p) !== -1);
            if (ledConflictPins.length > 0 && WomModuleManager.isLedConflictActive(this.boardInstance)) {
                this.showLedPinConflictWarning(moduleType, pins, ledConflictPins);
            }

            // 3. Instantiate the new module via registered factory
            const factory = WomModuleManager.factories[moduleType];
            if (!factory) {
                console.warn(`[WoM Sim] No factory registered for module type "${moduleType}"`);
                return null;
            }

            const mod = factory(pins, args);
            this.modulesByPinKey[pinKey] = mod;
            for (const pin of pins) {
                this.pinOwner[pin] = mod;
            }
            this.updateAudioSpeakerIcon();

            // 4. Allocate 2D grid slot and position module
            const slot = this.allocateGridSlot(mod.colSpan, mod.rowSpan);
            this.moduleSlotByPinKey[pinKey] = {
                row: slot.row,
                col: slot.col,
                colSpan: mod.colSpan,
                rowSpan: mod.rowSpan
            };
            const modX = WomModuleManager.START_X + slot.col * (WomModuleManager.CELL_W + WomModuleManager.GAP_X);
            const modY = WomModuleManager.START_Y + slot.row * (WomModuleManager.CELL_H + WomModuleManager.GAP_Y);

            mod.element.setAttribute("transform", `translate(${modX}, ${modY})`);
            this.modulesGroup!.appendChild(mod.element);

            if (mod.setKeyboardModeVisible) {
                mod.setKeyboardModeVisible(WomKeyboardManager.getInstance().isActive());
            }

            // 5. Draw Bezier signal wires from module pads to micro:bit edge connector
            this.drawWiresForModule(mod, modX, modY);

            // Keep keyboard toggle button & speaker layer above newly added wires/modules
            const b = this.boardInstance || board();
            if (b && b.view) {
                if (this.keyboardBtnGroup && b.view.contains(this.keyboardBtnGroup)) {
                    b.view.appendChild(this.keyboardBtnGroup);
                }
                if (this.speakerGroup && b.view.contains(this.speakerGroup)) {
                    b.view.appendChild(this.speakerGroup);
                }
            }

            // 6. Expand SVG viewBox and simulator aspect ratio to fit all rows
            this.updateViewBox();

            if (mod.updateState) mod.updateState();
            return mod as T;
        }

        public hasModuleType(moduleType: string): boolean {
            for (const key of Object.keys(this.modulesByPinKey)) {
                if (this.modulesByPinKey[key].moduleType === moduleType) {
                    return true;
                }
            }
            return false;
        }

        public removeModule(pins: string[]): boolean {
            const pinKey = WomModuleManager.canonicalPinKey(pins);
            const mod = this.modulesByPinKey[pinKey];
            if (!mod) return false;

            if (mod.dispose) {
                mod.dispose();
            }
            if (mod.element && mod.element.parentNode) {
                mod.element.parentNode.removeChild(mod.element);
            }
            const wireGroup = this.wiresByPinKey[pinKey];
            if (wireGroup && wireGroup.parentNode) {
                wireGroup.parentNode.removeChild(wireGroup);
            }
            delete this.wiresByPinKey[pinKey];

            const slot = this.moduleSlotByPinKey[pinKey];
            if (slot) {
                for (let dr = 0; dr < slot.rowSpan; dr++) {
                    const row = this.occupied[slot.row + dr];
                    if (!row) continue;
                    for (let dc = 0; dc < slot.colSpan; dc++) {
                        row[slot.col + dc] = false;
                    }
                }
                while (this.occupied.length > 0 && this.occupied[this.occupied.length - 1].every(v => !v)) {
                    this.occupied.pop();
                }
                delete this.moduleSlotByPinKey[pinKey];
            }

            for (const p of mod.pins) {
                if (this.pinOwner[p] === mod) {
                    delete this.pinOwner[p];
                }
            }
            delete this.modulesByPinKey[pinKey];

            this.checkSoundPinConflict();
            this.updateViewBox();
            return true;
        }

        public clearAllModules(): void {
            for (const key of Object.keys(this.modulesByPinKey)) {
                const mod = this.modulesByPinKey[key];
                if (mod && mod.dispose) {
                    mod.dispose();
                }
                if (mod && mod.element && mod.element.parentNode) {
                    mod.element.parentNode.removeChild(mod.element);
                }
            }
            this.modulesByPinKey = {};
            this.wiresByPinKey = {};
            this.moduleSlotByPinKey = {};
            this.pinOwner = {};
            this.occupied = [];
            this.warningsShown = {};
            this.soundWarningElement = null;
            this.soundWarningMsg = null;

            if (this.wiresGroup) {
                while (this.wiresGroup.firstChild) {
                    this.wiresGroup.removeChild(this.wiresGroup.firstChild);
                }
            }
            if (this.modulesGroup) {
                while (this.modulesGroup.firstChild) {
                    this.modulesGroup.removeChild(this.modulesGroup.firstChild);
                }
            }
            if (this.warningGroup) {
                while (this.warningGroup.firstChild) {
                    this.warningGroup.removeChild(this.warningGroup.firstChild);
                }
            }
        }

        public syncKeyboardMode(enabled: boolean): void {
            this.updateKeyboardButtonVisual();
            for (const key of Object.keys(this.modulesByPinKey)) {
                const mod = this.modulesByPinKey[key];
                if (!mod) continue;
                if (mod.setKeyboardModeVisible) {
                    mod.setKeyboardModeVisible(enabled);
                }
                if (!enabled && mod.onKeyboardModeDisabled) {
                    mod.onKeyboardModeDisabled();
                }
            }
        }

        public setKeyBadgePressed(key: string, pressed: boolean): void {
            for (const pinKey of Object.keys(this.modulesByPinKey)) {
                const mod = this.modulesByPinKey[pinKey];
                if (mod && mod.setKeyBadgePressed) {
                    mod.setKeyBadgePressed(key, pressed);
                }
            }
        }

        public dispatchKeyDown(key: string): void {
            for (const pinKey of Object.keys(this.modulesByPinKey)) {
                const mod = this.modulesByPinKey[pinKey];
                if (mod && mod.onKeyDown) {
                    mod.onKeyDown(key);
                }
            }
        }

        public dispatchKeyUp(key: string): void {
            for (const pinKey of Object.keys(this.modulesByPinKey)) {
                const mod = this.modulesByPinKey[pinKey];
                if (mod && mod.onKeyUp) {
                    mod.onKeyUp(key);
                }
            }
        }

        public dispatchKeyTick(
            heldKeys: ReadonlySet<string>,
            dtSec: number,
            getHoldMs: (key: string) => number
        ): void {
            for (const pinKey of Object.keys(this.modulesByPinKey)) {
                const mod = this.modulesByPinKey[pinKey];
                if (mod && mod.onKeyTick) {
                    mod.onKeyTick(heldKeys, dtSec, getHoldMs);
                }
            }
        }

        public getModuleByPins<T extends IWomModule = IWomModule>(pins: string[]): T | undefined {
            const key = WomModuleManager.canonicalPinKey(pins);
            return this.modulesByPinKey[key] as T | undefined;
        }

        public updateAllModules(): void {
            for (const key of Object.keys(this.modulesByPinKey)) {
                const mod = this.modulesByPinKey[key];
                if (mod && mod.updateState) {
                    mod.updateState();
                }
            }
        }

        private allocateGridSlot(colSpan: 1 | 2, rowSpan: 1 | 2): { row: number; col: number } {
            for (let r = 0; r < 50; r++) {
                if (!this.occupied[r]) this.occupied[r] = [false, false, false];
                if (rowSpan === 2 && !this.occupied[r + 1]) this.occupied[r + 1] = [false, false, false];

                for (let c = 0; c <= WomModuleManager.GRID_COLS - colSpan; c++) {
                    let fits = true;
                    for (let dr = 0; dr < rowSpan; dr++) {
                        for (let dc = 0; dc < colSpan; dc++) {
                            if (this.occupied[r + dr][c + dc]) {
                                fits = false;
                                break;
                            }
                        }
                        if (!fits) break;
                    }
                    if (fits) {
                        for (let dr = 0; dr < rowSpan; dr++) {
                            for (let dc = 0; dc < colSpan; dc++) {
                                this.occupied[r + dr][c + dc] = true;
                            }
                        }
                        return { row: r, col: c };
                    }
                }
            }
            return { row: 0, col: 0 };
        }

        private drawWiresForModule(mod: IWomModule, modX: number, modY: number): void {
            const boardView = this.getBoardView();
            if (!boardView || !this.wiresGroup) return;

            const moduleWireGroup = <SVGGElement>svg.child(this.wiresGroup, "g", {
                class: "wom-module-wires"
            });
            this.wiresByPinKey[mod.pinKey] = moduleWireGroup;

            const pads = mod.getWirePads();
            pads.forEach((pad, idx) => {
                const pinName = pad.targetPin;
                // Strictly skip any GND or 3v3/VCC wires; only draw signal wires (P0..P20)
                if (
                    !pinName ||
                    pinName.indexOf("P") !== 0 ||
                    pinName === "+3v3" ||
                    pinName === "3v3" ||
                    pinName === "3V" ||
                    pinName === "VCC" ||
                    pinName === "GND"
                ) {
                    return;
                }

                let boardCoord = boardView.getCoord(pinName);
                if (!boardCoord) return;

                const wireColor = pad.color || getPinWireColor(pinName);
                const x1 = modX + pad.x;
                const y1 = modY + pad.y;
                const x2 = boardCoord[0];
                const y2 = boardCoord[1];

                const dy = Math.max(40, Math.abs(y1 - y2) * 0.45);
                const jitter = (idx - 0.5) * 6;
                const d = `M ${x1} ${y1} C ${x1 + jitter} ${y1 - dy}, ${x2 + jitter} ${y2 + dy}, ${x2} ${y2}`;

                // Subtle shadow under wire for readability
                svg.child(moduleWireGroup, "path", {
                    d,
                    fill: "none",
                    stroke: "rgba(0,0,0,0.35)",
                    "stroke-width": 4.5,
                    "stroke-linecap": "round"
                });
                svg.child(moduleWireGroup, "path", {
                    d,
                    fill: "none",
                    stroke: wireColor,
                    "stroke-width": 3,
                    "stroke-linecap": "round",
                    opacity: 0.92
                });
            });
        }

        private createWarningBanner(
            msg: string,
            fill: string,
            stroke: string,
            extraClass?: string
        ): SVGGElement | null {
            if (!this.warningGroup) return null;

            const bannerIndex = Object.keys(this.warningsShown).length - 1;
            const yOffset = 412 + bannerIndex * 26;
            const attrs: any = { transform: `translate(46, ${yOffset})` };
            if (extraClass) attrs.class = extraClass;

            const g = <SVGGElement>svg.child(this.warningGroup, "g", attrs);
            svg.child(g, "rect", {
                x: 0,
                y: 0,
                width: 444,
                height: 22,
                rx: 4,
                fill,
                stroke,
                "stroke-width": 1
            });
            const t = svg.child(g, "text", {
                x: 8,
                y: 15,
                fill: "#ffffff",
                "font-family": "monospace, sans-serif",
                "font-size": "10.5px",
                "font-weight": "bold"
            });
            t.textContent = `⚠️ ${msg}`;
            this.updateViewBox();
            return g;
        }

        private showPinConflictWarning(
            attemptedType: string,
            attemptedPins: string[],
            existingOwner: IWomModule,
            conflictPin?: string
        ): void {
            const pinDesc = conflictPin ? conflictPin : attemptedPins.join(", ");
            const msg = `Pin conflict on ${pinDesc}: already used by ${existingOwner.displayName} (${existingOwner.pins.join(",")}), cannot attach ${attemptedType}.`;
            if (this.warningsShown[msg]) return;
            this.warningsShown[msg] = true;

            console.warn(`[WoM Sim] ${msg}`);
            this.createWarningBanner(msg, "#b91c1c", "#fca5a5");
        }

        public showLedPinConflictWarning(
            attemptedType: string,
            attemptedPins: string[],
            conflictPins: string[],
            displayName?: string
        ): void {
            const pinDesc = conflictPins.join(", ");
            const targetName = displayName || attemptedType;
            const msg = `Pin conflict on ${pinDesc}: pin(s) shared with micro:bit LED screen; call led.enable(false) to use for ${targetName}.`;
            if (this.warningsShown[msg]) return;
            this.warningsShown[msg] = true;

            console.warn(`[WoM Sim] ${msg}`);
            this.createWarningBanner(msg, "#c2410c", "#fdba74");
        }

        public setAudioPin(pinId: number): void {
            this.currentAudioPin = pinIdToName(pinId);
            this.audioPinConfigured = true;
            this.checkSoundPinConflict();
        }

        public setAudioPinEnabled(enabled: boolean): void {
            this.audioPinEnabled = !!enabled;
            (pxsim.pins as any).edgeConnectorSoundDisabled = !enabled;
            if (enabled) this.audioPinConfigured = true;
            this.checkSoundPinConflict();
        }

        public onAudioPitchTriggered(): void {
            if (!this.audioPinConfigured) {
                this.audioPinConfigured = true;
                this.checkSoundPinConflict();
            }
        }

        public isAudioPinActive(): boolean {
            if (!this.audioPinConfigured || !this.audioPinEnabled) return false;
            if (typeof pxsim !== "undefined" && pxsim.pins && (pxsim.pins as any).edgeConnectorSoundDisabled) {
                return false;
            }
            return true;
        }

        public isAudioPinConflictActive(pins: string[]): boolean {
            return this.isAudioPinActive() && pins.indexOf(this.currentAudioPin) !== -1;
        }

        public checkSoundPinConflict(): void {
            if (!this.isAudioPinActive()) {
                this.clearSoundPinConflictWarning();
            } else {
                const owner = this.pinOwner[this.currentAudioPin];
                if (owner) {
                    this.showSoundPinConflictWarning(owner.moduleType, owner.pins, this.currentAudioPin, owner.displayName);
                } else {
                    this.clearSoundPinConflictWarning();
                }
            }
            this.updateAudioSpeakerIcon();
        }

        public showSoundPinConflictWarning(moduleType: string, pins: string[], soundPin: string, displayName?: string): void {
            const targetName = displayName || moduleType;
            const msg = `Pin conflict on ${soundPin}: pin is used for audio output; call pins.setAudioPinEnabled(false) to use for ${targetName}.`;
            if (this.warningsShown[msg]) return;
            this.warningsShown[msg] = true;
            this.soundWarningMsg = msg;
            console.warn(`[WoM Sim] ${msg}`);
            this.soundWarningElement = this.createWarningBanner(msg, "#c2410c", "#fdba74", "wom-warning-sound");
            this.updateAudioSpeakerIcon();
        }

        public clearSoundPinConflictWarning(): void {
            if (this.soundWarningMsg) {
                delete this.warningsShown[this.soundWarningMsg];
                this.soundWarningMsg = null;
            }
            if (this.soundWarningElement) {
                this.soundWarningElement.remove();
                this.soundWarningElement = null;
                if (this.warningGroup) {
                    for (let i = 0; i < this.warningGroup.children.length; i++) {
                        (this.warningGroup.children[i] as SVGGElement).setAttribute("transform", `translate(46, ${412 + i * 26})`);
                    }
                }
                this.updateViewBox();
            }
            this.updateAudioSpeakerIcon();
        }

        public updateAudioSpeakerIcon(): void {
            const b = this.boardInstance || board();
            if (!b || !b.view) return;
            if (!this.speakerGroup || !b.view.contains(this.speakerGroup)) {
                this.speakerGroup = <SVGGElement>svg.child(b.view, "g", { class: "wom-speaker-layer" });
            }
            while (this.speakerGroup.firstChild) {
                this.speakerGroup.removeChild(this.speakerGroup.firstChild);
            }
            if (!this.isAudioPinActive()) {
                this.speakerGroup.style.display = "none";
                return;
            }
            this.speakerGroup.style.display = "";

            const pinName = this.currentAudioPin;
            const boardView = this.getBoardView();
            const coord = boardView ? boardView.getCoord(pinName) : null;
            const isBig = pinName === "P0" || pinName === "P1" || pinName === "P2";
            const x = coord ? coord[0] : (pinName === "P1" ? 139.3 : pinName === "P2" ? 249.4 : 40.5);
            const y = isBig ? 341.6 : 366;
            const conflict = !!this.pinOwner[pinName];

            const g = svg.child(this.speakerGroup, "g", {
                transform: `translate(${x}, ${y})`,
                style: "cursor: pointer; pointer-events: auto;",
                title: conflict ? `Audio output conflict on ${pinName}` : `Audio output: ${pinName}`
            });
            svg.child(g, "circle", {
                cx: 0, cy: 0, r: isBig ? 10 : 8,
                fill: conflict ? "#7f1d1d" : "#0f172a",
                stroke: conflict ? "#ef4444" : "#38bdf8",
                "stroke-width": 1.5
            });
            const cone = svg.child(g, "g", { transform: isBig ? "" : "scale(0.8)" });
            svg.child(cone, "polygon", { points: "-5,-2.5 -2,-2.5 1.5,-5.5 1.5,5.5 -2,2.5 -5,2.5", fill: "#fff" });
            svg.child(cone, "path", { d: "M 3.5 -3 C 4.7 -1.5 4.7 1.5 3.5 3", fill: "none", stroke: "#fff", "stroke-width": 1.2, "stroke-linecap": "round" });
            svg.child(cone, "path", { d: "M 5.8 -5 C 7.5 -2.5 7.5 2.5 5.8 5", fill: "none", stroke: "#fff", "stroke-width": 1.2, "stroke-linecap": "round" });
        }

        private updateViewBox(): void {
            const b = this.boardInstance || board();
            if (!b || !b.view) return;
            const numRows = this.occupied.length;
            const numWarnings = Object.keys(this.warningsShown).length;
            const warningExtra = Math.max(0, (numWarnings - 1) * 26);
            const womHeight = numRows > 0
                ? WomModuleManager.START_Y + numRows * (WomModuleManager.CELL_H + WomModuleManager.GAP_Y) + 16
                : 445;
            const requiredHeight = Math.max(445 + warningExtra, womHeight);
            b.view.setAttribute("viewBox", `0 0 500 ${requiredHeight}`);

            if (requiredHeight !== this.lastPostedHeight && typeof Runtime !== "undefined" && Runtime.postMessage) {
                this.lastPostedHeight = requiredHeight;
                Runtime.postMessage(<SimulatorAspectRatioMessage>{
                    type: "aspectratio",
                    value: 500 / requiredHeight,
                    frameid: Embed ? Embed.frameid : undefined
                });
            }
        }
    }
}
