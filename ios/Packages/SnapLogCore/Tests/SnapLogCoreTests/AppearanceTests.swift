import SnapLogCore
import Testing

@Test func theAppIsDarkUntilLightIsChosen() {
    #expect(Appearance.standard == .dark)
}

/// The kept values: a change of one would forget the choice of everyone who made it.
@Test func theKeptValuesAreThePages() {
    #expect(Appearance.key == "appearance")
    #expect(Appearance.allCases.map(\.rawValue) == ["dark", "light"])
    #expect(Appearance(rawValue: "purple") == nil)
}

@Test func theChoicesAreInThePagesOrderAndWords() {
    #expect(Appearance.allCases.map(\.label) == ["Dark", "Light"])
}
