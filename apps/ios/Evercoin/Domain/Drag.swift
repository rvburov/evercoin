import Foundation

// Плитку ведут к верхнему или нижнему краю: главная едет на 14 точек за кадр, как на Android.
// Ответ — доля прокрутки для scrollTo(anchor:): 0 — верх, 1 — низ; nil — палец не у края или ехать некуда.
// finger, viewport и content — в координатах экрана
func autoScrollStep(finger: CGFloat, viewport: CGRect, content: CGRect) -> CGFloat? {
    let room = content.height - viewport.height
    guard room > 0 else { return nil }
    let step: CGFloat = finger > viewport.maxY - 90 ? 14 : (finger < viewport.minY + 60 ? -14 : 0)
    let offset = viewport.minY - content.minY
    let next = min(max(offset + step, 0), room)
    return next == offset ? nil : next / room
}
