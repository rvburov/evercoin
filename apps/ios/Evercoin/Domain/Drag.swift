import Foundation

// Плитку ведут к верхнему или нижнему краю: главная едет на 14 точек за кадр, как на Android.
// Ответ — доля прокрутки для scrollTo(anchor:): 0 — верх, 1 — низ; nil — палец не у края или ехать некуда.
// Все в координатах экрана: палец, верх и низ видимой части, верх и высота содержимого
func autoScrollStep(finger: Double, top: Double, bottom: Double, contentTop: Double, contentHeight: Double) -> Double? {
    let room = contentHeight - (bottom - top)
    guard room > 0 else { return nil }
    let step: Double = finger > bottom - 90 ? 14 : (finger < top + 60 ? -14 : 0)
    let offset = top - contentTop
    let next = min(max(offset + step, 0), room)
    return next == offset ? nil : next / room
}
