/**
 * Pixel-art hero scene for the 2027 Drumheller Marathon page.
 *
 * Renders a low-resolution morning view down Rainier Vista: the fountain, its jets, a few ducks and a
 * field of tiny runners doing laps. Everything is drawn procedurally to a small canvas that is
 * scaled up with nearest-neighbor filtering, so there are no sprite sheets to maintain.
 *
 * Usage:
 *   const toy = createPixelFountain(document.querySelector("#hero-toy"), {
 *       onLap: (laps) => {...},       // the highlighted runner finished a lap
 *       onDirection: (dir) => {...},  // 1 = clockwise, -1 = counterclockwise
 *   });
 */

const TAU = Math.PI * 2;
const FINISH_ANGLE = Math.PI / 2; // Bottom of the loop, closest to the viewer
const STEP_MS = 1000 / 30;

// 4x4 ordered dither thresholds
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(v => (v + 0.5) / 16);

const SKY = ["#3f86d8", "#5496e0", "#6ea8e8", "#8dbcef", "#abcff4", "#c6def6", "#dbe9f5"];
const SHIRTS = ["#ff5a5f", "#ffd23f", "#3ce0d0", "#ff7ac0", "#7c5cff", "#f4f4ff", "#ff9f1c", "#5ad1ff", "#9be564"];
const SKINS = ["#f6d2b0", "#e0a878", "#b97a50", "#8a5a3c", "#ffe0c4"];
const HAIRS = ["#2b1b12", "#5a3a1e", "#15151c", "#c98a2b", "#8a8a8a", "#b23a2a"];
const SHORTS = ["#1c1c2e", "#27336b", "#3a3a48"];

function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// "#rrggbb" -> little-endian ABGR for writing through a Uint32Array view of ImageData
function abgr(hex) {
    const n = parseInt(hex.slice(1), 16);
    return (0xff << 24) | ((n & 0xff) << 16) | (n & 0xff00) | (n >> 16);
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

export function createPixelFountain(container, opts = {}) {
    const reserveBottom = opts.reserveBottom ?? 0.22; // Fraction of height kept clear for page UI
    const flipSeconds = opts.flipSeconds ?? 30;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const canvas = document.createElement("canvas");
    canvas.style.cssText = "display:block;width:100%;height:100%;image-rendering:pixelated;image-rendering:crisp-edges";
    container.appendChild(canvas);
    const ctx = canvas.getContext("2d");
    const bg = document.createElement("canvas");
    const bgCtx = bg.getContext("2d");

    const rng = mulberry32(2027);
    let geo = null;
    let tick = 0;
    let direction = 1; // 1 = clockwise on screen
    let heroLaps = 0;
    let burst = 0;

    const runners = [];
    const ducks = [
        {a: 0.6, speed: 0.0035, radius: 0.62, ducklings: 3, quack: 0},
        {a: 3.6, speed: -0.0026, radius: 0.8, ducklings: 0, quack: 0},
    ];
    const clouds = [0, 1, 2, 3].map(i => ({x: rng(), y: 0.08 + rng() * 0.3, w: 14 + Math.floor(rng() * 16), speed: 0.012 + rng() * 0.02}));
    const shimmer = Array.from({length: 60}, () => ({u: rng() * 2 - 1, v: rng() * 2 - 1, phase: rng() * TAU, speed: 0.04 + rng() * 0.06, bright: rng() < 0.3}));
    let particles = [];

    function makeRunner(i) {
        const lapSeconds = i === 0 ? 9 : 7.5 + rng() * 8;
        return {
            a: rng() * TAU,
            speed: TAU / (lapSeconds * 30),
            dir: 1,
            lane: i === 0 ? 0 : rng() * 2 - 1,
            shirt: i === 0 ? "#ffd23f" : pick(rng, SHIRTS),
            skin: pick(rng, SKINS),
            hair: pick(rng, HAIRS),
            shorts: pick(rng, SHORTS),
            face: 1,
            stride: Math.floor(rng() * 4),
            cadence: 3 + Math.floor(rng() * 2), // Logic ticks per animation frame
            hop: 0,
            hero: i === 0,
        };
    }

    function layout() {
        const rect = container.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) return false;
        const px = clamp(Math.round(Math.min(rect.width, rect.height) / 220), 2, 6);
        const W = Math.ceil(rect.width / px);
        const H = Math.ceil(rect.height / px);
        const hy = Math.round(H * 0.4);
        const avail = H * (1 - reserveBottom) - hy;
        let ryo = Math.floor(avail / 2 - 5);
        const rxo = Math.min(Math.floor(W * 0.45), Math.round(ryo / 0.34));
        ryo = Math.min(ryo, Math.round(rxo * 0.34));
        const cx = Math.floor(W / 2);
        const cy = Math.round(hy + avail / 2 + 4);
        const rxb = rxo - Math.max(10, Math.round(rxo * 0.14));
        const ryb = ryo - Math.max(6, Math.round(ryo * 0.2));
        geo = {
            px, W, H, hy, cx, cy, rxo, ryo, rxb, ryb,
            rxr: (rxo + rxb) / 2, ryr: (ryo + ryb) / 2 + 1,
            jetHeight: cy - hy + Math.round(hy * 0.42), // Tall enough to clear the trees
        };
        canvas.width = bg.width = W;
        canvas.height = bg.height = H;
        ctx.imageSmoothingEnabled = false;

        const target = clamp(Math.round(W / 22), 8, 18);
        while (runners.length < target) runners.push(makeRunner(runners.length));
        runners.length = target;
        particles = [];
        paintBackground();
        return true;
    }

    function paintBackground() {
        const {W, H, hy, cx, cy, rxo, ryo, rxb, ryb} = geo;
        const image = bgCtx.createImageData(W, H);
        const buf = new Uint32Array(image.data.buffer);
        const bgRng = mulberry32(219);
        const set = (x, y, c) => {
            if (x >= 0 && x < W && y >= 0 && y < H) buf[y * W + x] = c;
        };
        const dither = (x, y, f) => f > BAYER[(y & 3) * 4 + (x & 3)];
        const inEllipse = (x, y, ex, ey, rx, ry) => ((x - ex) / rx) ** 2 + ((y - ey) / ry) ** 2 <= 1;

        // Sky
        const sky = SKY.map(abgr);
        for (let y = 0; y < hy; y++) {
            const t = Math.pow(y / hy, 1.15) * (sky.length - 1);
            const i = Math.min(Math.floor(t), sky.length - 2);
            for (let x = 0; x < W; x++) set(x, y, dither(x, y, t - i) ? sky[i + 1] : sky[i]);
        }

        // Rainier Vista: a gap in the trees with far hills and a small, distant Mount Rainier
        const gapHalf = Math.max(22, Math.round(W * 0.15));
        const hill = abgr("#6f958c"), hillTop = abgr("#8fb0a4");
        for (let dx = -gapHalf - 6; dx <= gapHalf + 6; dx++) {
            const h = 3 + Math.round(Math.sin(dx * 0.5) * 0.6 + Math.sin(dx * 0.21 + 1) * 0.8);
            for (let k = 0; k < h; k++) set(cx + dx, hy - 1 - k, k === h - 1 ? hillTop : hill);
        }
        // Drawn larger than life so it reads at this resolution; the conifers overlap its flanks
        const mw = Math.round(gapHalf * 1.3);
        const mh = Math.max(9, Math.round(Math.min(mw * 0.8, hy * 0.5)));
        const snow = abgr("#ffffff"), snowShade = abgr("#b7cdec"), rock = abgr("#7d99c8"), rockShade = abgr("#6683b6"), haze = abgr("#9db8de");
        const mountainBase = hy - 4;
        const mountainX = cx - Math.round(gapHalf * 0.4); // Left of the jet, as seen from the upper vista
        for (let dx = -mw; dx <= mw; dx++) {
            const u = dx / mw;
            let h = mh * Math.pow(Math.cos(u * Math.PI / 2), 1.3);
            h = Math.min(h, mh * 0.9 + Math.sin(dx * 0.7) * 0.7);
            // Little Tahoma, on the left shoulder
            h = Math.max(h, mh * (0.6 - Math.abs(u + 0.5) * 4.5));
            h = Math.round(Math.max(0, h));
            const snowLine = h * 0.62 + 1.5 * Math.sin(dx * 0.9) + (dx & 1);
            for (let k = 0; k < h; k++) {
                const depth = h - k;
                const lit = dx + depth * 0.5 < 0;
                let c = depth < snowLine ? (lit ? snow : snowShade) : (lit ? rock : rockShade);
                if (k < 2) c = haze;
                set(mountainX + dx, mountainBase - k, c);
            }
        }

        // Walls of conifers on either side of the vista. Trees nearer the gap are farther away:
        // smaller and hazier.
        const conifers = [];
        for (const side of [-1, 1]) {
            for (let d = gapHalf + 1; d < W / 2 + 6; d += 2 + Math.floor(bgRng() * 3)) {
                const near = clamp((d - gapHalf) / (W * 0.2), 0, 1);
                const ease = near * near * (3 - 2 * near);
                conifers.push({x: cx + side * d, near: ease, h: Math.round(hy * (0.2 + 0.4 * ease) * (0.75 + bgRng() * 0.4))});
            }
        }
        conifers.sort((a, b) => a.near - b.near);
        const greens = [["#44705f", "#527f6c", "#39624f"], ["#2c5a44", "#3a6d52", "#234a37"], ["#1d4634", "#2b5c42", "#153627"]]
            .map(set3 => set3.map(abgr));
        for (const t of conifers) {
            const [body, lit, dark] = greens[Math.min(2, Math.floor(t.near * 3))];
            for (let k = 0; k < t.h; k++) {
                const half = Math.floor(k * 0.2) + (k % 3 === 2 ? 1 : 0);
                const y = hy - t.h + k;
                for (let dx = -half; dx <= half; dx++) set(t.x + dx, y, dx < -half / 3 ? lit : (dx > half / 2 ? dark : body));
            }
        }

        // Lighter broadleaf trees in front of the conifers
        const leaf = abgr("#63a03c"), leafLit = abgr("#8cc653"), leafDark = abgr("#467f32");
        for (const side of [-1, 1]) {
            for (let d = gapHalf + 7 + bgRng() * 6; d < W / 2 + 4; d += 9 + bgRng() * 12) {
                const r = 3 + Math.floor(bgRng() * 4 + Math.min(3, d / 40));
                const tx = Math.round(cx + side * d), ty = hy - r;
                for (let y = -r; y <= r; y++) {
                    for (let x = -r; x <= r; x++) {
                        if (x * x + y * y * 1.3 > r * r) continue;
                        set(tx + x, ty + y, (x + y < -r * 0.5) ? leafLit : (y > r * 0.35 ? leafDark : leaf));
                    }
                }
            }
        }

        // Brick halls at the edges of the plaza
        if (W >= 150) {
            const brick = abgr("#b0613c"), brickDark = abgr("#99512f"), stone = abgr("#e6dabd");
            const slate = abgr("#4b5160"), slateLit = abgr("#626a7c"), glass = abgr("#2c4650");
            const bw = clamp(Math.round(W * 0.1), 16, 46);
            const bh = Math.round(hy * 0.6);
            for (const side of [-1, 1]) {
                const x0 = side === -1 ? 0 : W - bw;
                const top = hy - bh;
                for (let y = top; y < hy; y++) {
                    for (let x = x0; x < x0 + bw; x++) {
                        const row = y - top;
                        set(x, y, row >= bh - 2 ? stone : ((row % 3 === 2 && (x + row) % 4 === 0) ? brickDark : brick));
                    }
                }
                // Windows with stone sills
                for (let wy = top + 4; wy < hy - 6; wy += 7) {
                    for (let wx = x0 + 3; wx < x0 + bw - 3; wx += 5) {
                        for (let k = 0; k < 4; k++) {
                            set(wx, wy + k, glass);
                            set(wx + 1, wy + k, glass);
                        }
                        set(wx, wy + 4, stone);
                        set(wx + 1, wy + 4, stone);
                    }
                }
                // Left hall has a steep gable, right hall a low hipped roof
                const roofRows = side === -1 ? Math.floor(bw / 2) : Math.max(3, Math.floor(bw / 6));
                for (let k = 0; k < roofRows; k++) {
                    const inset = side === -1 ? k : k * 2;
                    for (let x = x0 + inset; x < x0 + bw - inset; x++) set(x, top - 1 - k, x - x0 < bw / 2 ? slateLit : slate);
                }
            }
        }

        // Lawn
        const lawnFar = abgr("#78b266"), lawnNear = abgr("#4a9550");
        for (let y = hy; y < H; y++) {
            const f = (y - hy) / (H - hy);
            for (let x = 0; x < W; x++) set(x, y, dither(x, y, f * 0.9 + 0.05) ? lawnNear : lawnFar);
        }

        // Paving: 0 = lawn, 1 = paved, 2 = fountain, 3 = hedge
        const mask = new Uint8Array(W * H);
        const paving = abgr("#c9c5bc"), pavingShade = abgr("#a39e94"), pavingSpeck = abgr("#bcb7ad");
        const mark = (x, y, v) => {
            if (x >= 0 && x < W && y >= 0 && y < H) mask[y * W + x] = v;
        };
        for (let y = hy; y < H; y++) {
            let half = 0;
            if (y < cy - ryo + 2) half = 3 + (y - hy) / Math.max(1, cy - ryo - hy) * 6;
            else if (y > cy + ryo - 2) half = 12 + (y - cy - ryo) / Math.max(1, H - cy - ryo) * 22;
            if (half) for (let x = Math.round(cx - half); x <= Math.round(cx + half); x++) mark(x, y, 1);
        }
        for (let y = cy - ryo; y <= cy + ryo; y++) {
            for (let x = cx - rxo; x <= cx + rxo; x++) if (inEllipse(x, y, cx, cy, rxo, ryo)) mark(x, y, 1);
        }

        // Clipped hedge with roses, ringing the plaza
        const hedge = abgr("#2f6a2c"), hedgeTop = abgr("#4f9440"), hedgeDark = abgr("#234f22");
        const roses = ["#ff8fb8", "#fff4e0", "#ff5a6e", "#ffd0dc"].map(abgr);
        for (let y = cy - ryo - 6; y <= cy + ryo + 6; y++) {
            for (let x = cx - rxo - 8; x <= cx + rxo + 8; x++) {
                if (x < 0 || x >= W || y < hy + 1 || y >= H || mask[y * W + x] !== 0) continue;
                if (!inEllipse(x, y, cx, cy, rxo + 7, ryo + 5) || inEllipse(x, y, cx, cy, rxo + 2, ryo + 1)) continue;
                mark(x, y, 3);
            }
        }
        for (let y = hy; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const m = mask[y * W + x];
                const below = y + 1 < H ? mask[(y + 1) * W + x] : m;
                const above = y > 0 ? mask[(y - 1) * W + x] : m;
                if (m === 1) {
                    set(x, y, below === 0 ? pavingShade : (bgRng() < 0.04 ? pavingSpeck : paving));
                } else if (m === 3) {
                    set(x, y, above !== 3 ? hedgeTop : (below !== 3 ? hedgeDark : (bgRng() < 0.16 ? roses[Math.floor(bgRng() * roses.length)] : hedge)));
                }
            }
        }

        // Fountain: wall, rim, water
        const wall = abgr("#a39b8c"), wallDark = abgr("#7f786c"), rim = abgr("#ded8cb"), rimShade = abgr("#bab2a2");
        const waterFar = abgr("#9cc0cc"), waterNear = abgr("#4f879c");
        const wallHeight = 2;
        for (let y = cy - ryb; y <= cy + ryb + wallHeight; y++) {
            for (let x = cx - rxb; x <= cx + rxb; x++) {
                const inBasin = inEllipse(x, y, cx, cy, rxb, ryb);
                if (!inBasin) {
                    if (inEllipse(x, y, cx, cy + wallHeight, rxb, ryb)) {
                        set(x, y, inEllipse(x, y, cx, cy + wallHeight - 1, rxb, ryb) ? wall : wallDark);
                        mark(x, y, 2);
                    }
                    continue;
                }
                mark(x, y, 2);
                if (!inEllipse(x, y, cx, cy, rxb - 3, ryb - 2)) {
                    set(x, y, y > cy && !inEllipse(x, y, cx, cy - 1, rxb, ryb) ? rimShade : rim);
                } else {
                    const f = (y - (cy - ryb)) / (2 * ryb);
                    set(x, y, dither(x, y, f) ? waterNear : waterFar);
                }
            }
        }

        // Finish line across the near side of the loop, with a turnaround cone
        const white = abgr("#ffffff"), black = abgr("#1a1a24"), cone = abgr("#ff7a1a");
        for (let y = cy + ryb + wallHeight + 1; y <= cy + ryo; y++) {
            for (let x = cx - 1; x <= cx + 1; x++) if (mask[y * W + x] === 1) set(x, y, ((x + y) & 1) ? white : black);
        }
        set(cx + 3, cy + ryo - 1, cone);
        set(cx + 3, cy + ryo, cone);
        set(cx + 2, cy + ryo, cone);
        set(cx + 4, cy + ryo, cone);
        set(cx + 3, cy + ryo - 2, white);

        // A few daisies in the lawn
        const daisies = ["#fff4e0", "#ffe27a"].map(abgr);
        for (let i = 0; i < W * (H - hy) / 320; i++) {
            const x = Math.floor(bgRng() * W), y = hy + 2 + Math.floor(bgRng() * (H - hy - 2));
            if (mask[y * W + x] === 0) set(x, y, daisies[Math.floor(bgRng() * daisies.length)]);
        }

        bgCtx.putImageData(image, 0, 0);
    }

    // --- Simulation ---

    function crossedFinish(before, after) {
        const wrap = a => Math.atan2(Math.sin(a - FINISH_ANGLE), Math.cos(a - FINISH_ANGLE));
        const d0 = wrap(before), d1 = wrap(after);
        return Math.abs(d0) < 1 && Math.abs(d1) < 1 && (d0 < 0) !== (d1 < 0);
    }

    function step() {
        tick++;
        if (tick % Math.round(flipSeconds * 30) === 0) {
            direction = -direction;
            opts.onDirection?.(direction);
        }

        for (const r of runners) {
            const before = r.a;
            r.a += r.speed * r.dir;
            if (crossedFinish(before, r.a)) {
                if (r.hero) {
                    heroLaps++;
                    opts.onLap?.(heroLaps);
                }
                // Runners only turn around at the finish line marker
                r.dir = direction;
            }
            const dx = -Math.sin(r.a) * r.dir;
            if (Math.abs(dx) > 0.15) r.face = dx > 0 ? 1 : -1;
            if (tick % r.cadence === 0) r.stride = (r.stride + 1) % 4;
            if (r.hop > 0) r.hop--;
        }

        for (const d of ducks) {
            d.a += d.speed;
            if (d.quack > 0) d.quack--;
        }
        for (const c of clouds) {
            c.x += c.speed / geo.W;
            if (c.x * geo.W - c.w > geo.W) c.x = -c.w / geo.W;
        }

        // Fountain jets
        const {cx, cy, rxb, ryb, jetHeight} = geo;
        const g = 0.08;
        const boost = burst > 0 ? 1.22 : 1;
        if (burst > 0) burst--;
        const v0 = Math.sqrt(2 * g * jetHeight) * boost;
        for (let i = 0; i < 6; i++) {
            particles.push({x: cx + rng() * 3 - 1.5, y: cy - 1, vx: (rng() - 0.5) * 0.35, vy: -v0 * (0.84 + rng() * 0.16), floor: cy + rng() * 3 - 1, drift: 0.006});
        }
        // Ring of smaller jets, angled in toward the middle
        const ring = 8;
        for (let i = 0; i < ring; i++) {
            const a = (i + 0.5) / ring * TAU;
            const x = cx + Math.cos(a) * rxb * 0.46, y = cy + Math.sin(a) * ryb * 0.46;
            for (let n = 0; n < 2; n++) {
                particles.push({x, y, vx: -Math.cos(a) * rxb * 0.0042 + (rng() - 0.5) * 0.08, vy: -v0 * 0.42 * (0.88 + rng() * 0.12), floor: cy + Math.sin(a) * ryb * 0.2 + rng() * 2, drift: 0});
            }
        }
        for (const p of particles) {
            p.vy += g;
            if (p.vy > 0) p.vx += p.drift; // Spray from the top of the plume blows downwind
            p.x += p.vx;
            p.y += p.vy;
        }
        particles = particles.filter(p => p.vy < 0 || p.y < p.floor);
    }

    // --- Drawing ---

    function rect(x, y, w, h, color) {
        ctx.fillStyle = color;
        ctx.fillRect(x, y, w, h);
    }

    function drawRunner(r, x, y) {
        const s = r.face;
        // Sprite is authored facing right around x = 0 and mirrored for left
        const R = (dx, dy, w, h, c) => rect(x + (s === 1 ? dx : -dx - w + 1), y + dy, w, h, c);
        const hop = r.hop > 0 ? Math.round(Math.sin((r.hop / 14) * Math.PI) * 5) : 0;
        rect(x - 2, y, 5, 1, "rgba(20,25,50,.35)");
        y -= hop;
        const f = r.stride;
        const shoe = "#fafafa";
        if (f === 0) {
            R(-1, -3, 1, 1, r.skin);
            R(-2, -2, 1, 1, shoe);
            R(1, -3, 1, 2, r.skin);
            R(1, -1, 2, 1, shoe);
        } else if (f === 2) {
            R(1, -3, 1, 1, r.skin);
            R(2, -2, 1, 1, shoe);
            R(-1, -3, 1, 2, r.skin);
            R(-1, -1, 1, 1, shoe);
        } else {
            R(0, -3, 1, 2, r.skin);
            R(0, -1, 2, 1, shoe);
        }
        if (f === 1 || f === 3) y -= 1; // Upper body bounces between strides
        R(-1, -4, 3, 1, r.shorts);
        R(-1, -7, 3, 3, r.shirt);
        if (f === 0) {
            R(2, -6, 1, 1, r.skin);
            R(-2, -5, 1, 1, r.skin);
        } else if (f === 2) {
            R(-2, -6, 1, 1, r.skin);
            R(2, -5, 1, 1, r.skin);
        }
        R(-1, -10, 3, 3, r.skin);
        R(-1, -10, 3, 1, r.hair);
        R(-1, -9, 1, 1, r.hair);
        R(1, -9, 1, 1, "#1a1a24");
        if (r.hero) {
            const bob = (tick >> 3) & 1;
            rect(x - 2, y - 16 - bob, 5, 1, "#1a1a24");
            rect(x - 2, y - 15 - bob, 5, 1, "#ffd84a");
            rect(x - 1, y - 14 - bob, 3, 1, "#ffd84a");
            rect(x, y - 13 - bob, 1, 1, "#ffd84a");
        }
    }

    function drawDuck(x, y, face, quack) {
        const R = (dx, dy, w, h, c) => rect(x + (face === 1 ? dx : -dx - w + 1), y + dy, w, h, c);
        rect(x - 3 + ((tick >> 3) & 1), y, 6, 1, "rgba(200,220,255,.6)");
        R(-2, -2, 4, 2, "#8a5a34");
        R(-1, -2, 2, 1, "#b07a48");
        R(-3, -2, 1, 1, "#3a2a1a");
        R(1, -3, 1, 1, "#f4f4ff");
        R(1, -5, 2, 2, "#1f7a4a");
        R(3, -4, 1, 1, "#ffb52e");
        if (quack > 0) {
            rect(x, y - 11, 1, 3, "#ffffff");
            rect(x, y - 7, 1, 1, "#ffffff");
        }
    }

    function drawDuckling(x, y, face) {
        rect(x - 1 + ((tick >> 3) & 1), y, 3, 1, "rgba(200,220,255,.5)");
        rect(x, y - 2, 2, 2, "#ffe066");
        rect(face === 1 ? x + 2 : x - 1, y - 2, 1, 1, "#ff9f1c");
    }

    function drawCloud(c) {
        const {W, hy} = geo;
        const x = Math.floor(c.x * W), y = Math.floor(c.y * hy);
        rect(x + 2, y, c.w - 6, 1, "#ffffff");
        rect(x, y + 1, c.w, 2, "#ffffff");
        rect(x + 3, y - 1, Math.floor(c.w / 3), 1, "#ffffff");
        rect(x + 4, y + 3, c.w - 9, 1, "#c6d8ee");
    }

    function render() {
        const {cx, cy, rxb, ryb, rxr, ryr} = geo;
        ctx.drawImage(bg, 0, 0);
        for (const c of clouds) drawCloud(c);

        // Glints on the water
        for (const s of shimmer) {
            if (s.u * s.u + s.v * s.v > 0.8 || Math.sin(tick * s.speed + s.phase) < 0.35) continue;
            rect(Math.round(cx + s.u * (rxb - 4)), Math.round(cy + s.v * (ryb - 3)), 2 + (s.bright ? 1 : 0), 1, s.bright ? "#ffffff" : "#cfe4ea");
        }

        // Everything standing in the scene, painted back to front
        const things = [];
        for (const d of ducks) {
            const pos = a => [Math.round(cx + Math.cos(a) * rxb * d.radius * 0.9), Math.round(cy + Math.sin(a) * ryb * d.radius * 0.85)];
            const face = -Math.sin(d.a) * Math.sign(d.speed) > 0 ? 1 : -1;
            const [x, y] = pos(d.a);
            things.push({y, draw: () => drawDuck(x, y, face, d.quack)});
            for (let i = 1; i <= d.ducklings; i++) {
                const [dx, dy] = pos(d.a - Math.sign(d.speed) * i * 0.13);
                things.push({y: dy, draw: () => drawDuckling(dx, dy, face)});
            }
        }
        for (const r of runners) {
            const x = Math.round(cx + Math.cos(r.a) * (rxr + r.lane * 3.5));
            const y = Math.round(cy + Math.sin(r.a) * (ryr + r.lane * 2));
            things.push({y, draw: () => drawRunner(r, x, y)});
        }
        things.push({
            y: cy + 1, draw: () => {
                for (const p of particles) {
                    rect(Math.round(p.x), Math.round(p.y), 1, p.vy < 0 ? 2 : 1, p.vy < -0.6 ? "#ffffff" : (p.vy < 0.8 ? "#eef4fb" : "#c2d3e6"));
                }
            }
        });
        things.sort((a, b) => a.y - b.y);
        for (const t of things) t.draw();
    }

    // --- Lifecycle ---

    let raf = 0, last = 0, acc = 0, visible = true;

    function frame(now) {
        raf = requestAnimationFrame(frame);
        if (!geo) return;
        acc += Math.min(now - last, 250);
        last = now;
        let stepped = false;
        while (acc >= STEP_MS) {
            step();
            acc -= STEP_MS;
            stepped = true;
        }
        if (stepped) render();
    }

    function start() {
        if (raf || reducedMotion || !visible || document.hidden) return;
        last = performance.now();
        raf = requestAnimationFrame(frame);
    }

    function stop() {
        cancelAnimationFrame(raf);
        raf = 0;
    }

    function rebuild() {
        if (!layout()) return;
        // Let the jets fill in so the first visible frame isn't an empty basin
        for (let i = 0; i < 90; i++) step();
        render();
    }

    function onPointer(e) {
        if (!geo) return;
        const bounds = canvas.getBoundingClientRect();
        const x = (e.clientX - bounds.left) / bounds.width * geo.W;
        const y = (e.clientY - bounds.top) / bounds.height * geo.H;
        const {cx, cy, rxb, ryb, rxr, ryr} = geo;
        if (((x - cx) / rxb) ** 2 + ((y - cy) / ryb) ** 2 <= 1) {
            burst = 75;
            for (const d of ducks) d.quack = 30;
        } else {
            let best = null, bestDist = 18;
            for (const r of runners) {
                const dist = Math.hypot(cx + Math.cos(r.a) * rxr - x, cy + Math.sin(r.a) * ryr - 5 - y);
                if (dist < bestDist) {
                    best = r;
                    bestDist = dist;
                }
            }
            if (best && best.hop === 0) best.hop = 14;
        }
        if (reducedMotion) render();
    }

    const resizeObserver = new ResizeObserver(rebuild);
    resizeObserver.observe(container);
    const intersectionObserver = new IntersectionObserver(entries => {
        visible = entries[entries.length - 1].isIntersecting;
        visible ? start() : stop();
    });
    intersectionObserver.observe(container);
    const onVisibility = () => document.hidden ? stop() : start();
    document.addEventListener("visibilitychange", onVisibility);
    canvas.addEventListener("pointerdown", onPointer);

    rebuild();
    opts.onDirection?.(direction);
    start();

    return {
        destroy() {
            stop();
            resizeObserver.disconnect();
            intersectionObserver.disconnect();
            document.removeEventListener("visibilitychange", onVisibility);
            canvas.remove();
        }
    };
}
