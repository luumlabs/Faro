import AppKit
import QuartzCore

/// How the light looks: a flame leaves the panel's lighthouse, goes to the control and draws a loop round it, as a
/// person with a pen does; then the light goes slowly round that line, as a lighthouse's. The window server draws it
/// from what it is told, so a busy helper never makes it stutter. In points from the top left corner of its display.
/// One thread at a time, whichever it is.
final class LightDrawing: @unchecked Sendable {
    let stage = CALayer()
    private let flame = CAGradientLayer()
    private let mark = CALayer()
    private let glow = CAShapeLayer()
    private let ring = CALayer()
    private let edge = CAShapeLayer()
    private let line = CAShapeLayer()
    private let pen = CAShapeLayer()
    private let beam = CAShapeLayer()
    private let turn = CAGradientLayer()
    /// Where the control is, as it was last drawn: the next light leaves from there.
    private var drawn: CGRect?

    // The lamp of the lighthouse that is in the panel (ui/src/art/VoiceCoast.tsx).
    private static func ink(_ rgb: UInt32, _ alpha: CGFloat = 1) -> CGColor {
        CGColor(srgbRed: CGFloat(rgb >> 16 & 255) / 255, green: CGFloat(rgb >> 8 & 255) / 255, blue: CGFloat(rgb & 255) / 255, alpha: alpha)
    }
    private static let bulb = ink(0xfffbd8), lamp = ink(0xffb048), amber = ink(0xe8872e)
    /// The pen's, in points.
    private static let width: CGFloat = 2.5

    init(scale: CGFloat) {
        stage.isGeometryFlipped = true
        flame.type = .radial
        flame.colors = [Self.bulb, Self.bulb, Self.ink(0xffba59, 0.9), Self.ink(0xffb048, 0.32), Self.ink(0xffab42, 0)]
        flame.locations = [0, 0.09, 0.2, 0.48, 1]
        flame.startPoint = CGPoint(x: 0.5, y: 0.5)
        flame.endPoint = CGPoint(x: 1, y: 1)
        flame.bounds = CGRect(x: 0, y: 0, width: 54, height: 54)
        flame.opacity = 0
        mark.opacity = 0
        for shape in [glow, edge, line, pen, beam] { shape.contentsScale = scale }
        glow.fillColor = nil
        glow.shadowColor = Self.lamp
        glow.shadowOpacity = 1
        glow.shadowRadius = 7
        glow.shadowOffset = .zero
        // A thread of paper on each side of the line: it reads on a white page, on a dark one and on an orange one.
        edge.fillColor = nil
        edge.strokeColor = Self.ink(0xfffaf0, 0.32)
        edge.lineWidth = 1.4
        line.fillColor = Self.amber
        pen.fillColor = nil
        pen.strokeColor = CGColor(gray: 0, alpha: 1)
        // It uncovers the line and not its other end, which passes close to where it began.
        pen.lineWidth = 5.4
        pen.lineCap = .round
        beam.fillColor = Self.ink(0xffbf64)
        beam.shadowColor = Self.lamp
        beam.shadowOpacity = 1
        beam.shadowRadius = 5
        beam.shadowOffset = .zero
        turn.type = .conic
        turn.startPoint = CGPoint(x: 0.5, y: 0.5)
        turn.endPoint = CGPoint(x: 0.5, y: 0)
        let clear = CGColor(gray: 0, alpha: 0), full = CGColor(gray: 0, alpha: 1)
        turn.colors = [clear, full, clear, clear]
        turn.locations = [0, 0.17, 0.24, 1]
        ring.addSublayer(edge)
        ring.addSublayer(line)
        ring.mask = pen
        beam.mask = turn
        for part in [glow, ring, beam] { mark.addSublayer(part) }
        stage.addSublayer(mark)
        stage.addSublayer(flame)
    }

    /// Told to the window server here, not when some run loop comes round.
    private func draw(_ seconds: Double = 0, _ body: () -> Void) {
        CATransaction.begin()
        if seconds > 0 { CATransaction.setAnimationDuration(seconds) } else { CATransaction.setDisableActions(true) }
        body()
        CATransaction.commit()
        CATransaction.flush()
    }

    private static func animate(_ key: String, _ values: [Any], _ times: [NSNumber]? = nil, for seconds: Double, after: Double = 0, _ timing: CAMediaTimingFunctionName = .easeInEaseOut) -> CAKeyframeAnimation {
        let a = CAKeyframeAnimation(keyPath: key)
        a.values = values
        a.keyTimes = times
        a.duration = seconds
        a.beginTime = CACurrentMediaTime() + after
        a.fillMode = .backwards
        a.timingFunction = CAMediaTimingFunction(name: timing)
        return a
    }

    /// Goes to `rect` from where it is, or from `lamp`, and draws round it. `quick`: Faro is about to press it, and it
    /// is seen before it does. `still`: her Mac asks for less motion.
    func go(to rect: CGRect, from lamp: CGPoint?, quick: Bool, still: Bool) {
        let from = drawn.map { CGPoint(x: $0.midX, y: $0.midY) } ?? lamp
        shape(rect)
        for layer in [flame, mark, glow, pen, beam, turn] { layer.removeAllAnimations() }
        guard !still else {
            mark.opacity = 0
            return draw(0.2) { mark.opacity = 1 }
        }
        let loop = PenLoop(round: rect.size)
        let first = CGPoint(x: rect.minX + loop.line[0].x, y: rect.minY + loop.line[0].y)
        let far = from.map { hypot(first.x - $0.x, first.y - $0.y) } ?? 0
        let trip = from == nil || far < 12 ? 0 : quick ? min(0.17, 0.07 + far * 0.0001) : min(0.5, 0.2 + far * 0.0004)
        let round = quick ? 0.15 : min(0.52, 0.3 + loop.length * 0.0002)
        draw {
            mark.opacity = 1
            flame.position = first
            if let from, trip > 0 {
                // A slight arc: a hand carries it.
                let path = CGMutablePath()
                path.move(to: from)
                path.addQuadCurve(to: first, control: CGPoint(x: (from.x + first.x) / 2, y: (from.y + first.y) / 2 - min(54, far * 0.1)))
                let fly = Self.animate("position", [], for: trip)
                fly.values = nil
                fly.path = path
                flame.add(fly, forKey: "fly")
            }
            let along = CGMutablePath()
            along.addLines(between: loop.line, transform: CGAffineTransform(translationX: rect.minX, y: rect.minY))
            let writes = Self.animate("position", [], for: round, after: trip)
            writes.values = nil
            writes.path = along
            writes.calculationMode = .paced
            writes.fillMode = .removed
            flame.add(writes, forKey: "writes")
            flame.add(Self.animate("opacity", [0, 1, 1, 0], [0, 0.14, 0.78, 1], for: trip + round * 1.15, .linear), forKey: "burns")
            pen.add(Self.animate("strokeEnd", [0, 1], for: round, after: trip), forKey: "writes")
            // Its glow comes up behind the pen, never ahead of it.
            glow.add(Self.animate("opacity", [0, 1], for: 0.3, after: trip + round * 0.8), forKey: "lights")
            beam.add(Self.animate("opacity", [0, 1], for: 0.5, after: trip + round), forKey: "lights")
            // As slowly as a lighthouse's; a display's full pace would be spent on nothing.
            let sweep = CABasicAnimation(keyPath: "transform.rotation.z")
            sweep.fromValue = 0
            sweep.toValue = 2 * Double.pi
            sweep.duration = 5.6
            sweep.repeatCount = .infinity
            sweep.preferredFrameRateRange = CAFrameRateRange(minimum: 20, maximum: 30, preferred: 30)
            turn.add(sweep, forKey: "round")
        }
    }

    /// The loop, at once where the control is now.
    func shape(_ rect: CGRect) {
        guard rect != drawn else { return }
        let same = drawn.map { abs($0.width - rect.width) < 0.5 && abs($0.height - rect.height) < 0.5 } ?? false
        drawn = rect
        draw {
            mark.position = CGPoint(x: rect.midX, y: rect.midY)
            // Only its place: the window server moves what it already has.
            if same { return }
            mark.bounds = CGRect(origin: .zero, size: rect.size)
            for part in [glow, ring, edge, line, pen, beam] { part.frame = mark.bounds }
            let loop = PenLoop(round: rect.size)
            let thin = loop.ink(Self.width), wide = loop.ink(Self.width + 1.4)
            for shape in [glow, edge, line] { shape.path = thin }
            glow.shadowPath = thin
            beam.path = wide
            beam.shadowPath = wide
            let centre = CGMutablePath()
            centre.addLines(between: loop.line)
            pen.path = centre
            // Square, and as large as the loop and its glow can ever need while it turns.
            let side = hypot(rect.width, rect.height) + 90
            turn.bounds = CGRect(x: 0, y: 0, width: side, height: side)
            turn.position = CGPoint(x: rect.width / 2, y: rect.height / 2)
        }
    }

    enum Look: Equatable { case lit, dim, out }
    private var look = Look.lit

    /// Out of sight while its control is, and faint while nobody knows where it is.
    func show(_ now: Look) {
        guard now != look else { return }
        look = now
        draw(now == .lit ? 0.16 : 0.1) { mark.opacity = now == .lit ? 1 : now == .dim ? 0.28 : 0 }
    }

    /// Faro presses, or she has: the loop closes on it for a moment.
    func press() {
        draw { mark.add(Self.animate("transform.scale", [1, 0.93, 1], [0, 0.35, 1], for: 0.24, .easeOut), forKey: "press") }
    }

    func leave() {
        drawn = nil
        look = .out
        draw(0.18) {
            mark.opacity = 0
            flame.opacity = 0
        }
    }

    func reset() { look = .lit }
}

/// A line that a pen draws round a box of a size, from the box's top left corner: one loop, never quite even, that
/// ends a little past where it began. The same for the same size.
struct PenLoop {
    private(set) var line: [CGPoint] = []
    let length: CGFloat

    init(round size: CGSize) {
        let gap: CGFloat = 6
        let box = CGRect(origin: .zero, size: size).insetBy(dx: -gap, dy: -gap)
        let r = min(11, box.width / 2, box.height / 2)
        let across = box.width - 2 * r, down = box.height - 2 * r, corner = r * .pi / 2
        let whole = 2 * (across + down) + 4 * corner
        length = whole
        /// The point and the way out of the box, `s` along its edge from the end of the top left corner, clockwise.
        func at(_ s: CGFloat) -> (CGPoint, CGVector) {
            var s = s.truncatingRemainder(dividingBy: whole)
            let sides: [(CGFloat, CGPoint, CGVector, CGPoint)] = [
                (across, CGPoint(x: box.minX + r, y: box.minY), CGVector(dx: 1, dy: 0), CGPoint(x: box.maxX - r, y: box.minY + r)),
                (down, CGPoint(x: box.maxX, y: box.minY + r), CGVector(dx: 0, dy: 1), CGPoint(x: box.maxX - r, y: box.maxY - r)),
                (across, CGPoint(x: box.maxX - r, y: box.maxY), CGVector(dx: -1, dy: 0), CGPoint(x: box.minX + r, y: box.maxY - r)),
                (down, CGPoint(x: box.minX, y: box.maxY - r), CGVector(dx: 0, dy: -1), CGPoint(x: box.minX + r, y: box.minY + r)),
            ]
            for (length, start, way, centre) in sides {
                let out = CGVector(dx: way.dy, dy: -way.dx)
                if s <= length { return (CGPoint(x: start.x + way.dx * s, y: start.y + way.dy * s), out) }
                s -= length
                if s <= corner {
                    let a = s / r
                    let turned = CGVector(dx: out.dx * cos(a) + way.dx * sin(a), dy: out.dy * cos(a) + way.dy * sin(a))
                    return (CGPoint(x: centre.x + turned.dx * r, y: centre.y + turned.dy * r), turned)
                }
                s -= corner
            }
            return (CGPoint(x: box.minX + r, y: box.minY), CGVector(dx: 0, dy: -1))
        }
        let start = min(across * 0.3, 46), past = min(20, whole * 0.09)
        let steps = max(24, Int((whole + past) / 3))
        line = (0...steps).map { i in
            let s = (whole + past) * CGFloat(i) / CGFloat(steps), u = s / whole
            let tremor = 0.75 * sin(2 * .pi * (u + 0.12)) + 0.5 * sin(2 * .pi * (2.6 * u + 0.4))
            // It begins a little inside and ends outside: its two ends cross.
            let drift = -1.6 * max(0, 1 - u / 0.09) + 3.4 * max(0, (u - 0.9) / 0.1)
            let (p, out) = at(start + s)
            return CGPoint(x: p.x + out.dx * (tremor + drift), y: p.y + out.dy * (tremor + drift))
        }
    }

    /// The ink it leaves: as wide as the pen presses, and thin where it begins and ends.
    func ink(_ width: CGFloat) -> CGPath {
        let n = line.count
        var left: [CGPoint] = [], right: [CGPoint] = []
        for (i, p) in line.enumerated() {
            let a = line[max(0, i - 1)], b = line[min(n - 1, i + 1)]
            let along = max(0.001, hypot(b.x - a.x, b.y - a.y)), u = CGFloat(i) / CGFloat(n - 1)
            let presses = 0.92 + 0.24 * sin(2 * .pi * (1.4 * u + 0.05))
            let ends = min(1, 0.3 + CGFloat(i) / 5, 0.25 + CGFloat(n - 1 - i) / 7)
            let half = width * presses * ends / 2
            let side = CGVector(dx: (b.y - a.y) / along * half, dy: -(b.x - a.x) / along * half)
            left.append(CGPoint(x: p.x + side.dx, y: p.y + side.dy))
            right.append(CGPoint(x: p.x - side.dx, y: p.y - side.dy))
        }
        let path = CGMutablePath()
        path.addLines(between: left + right.reversed())
        path.closeSubpath()
        return path
    }
}
