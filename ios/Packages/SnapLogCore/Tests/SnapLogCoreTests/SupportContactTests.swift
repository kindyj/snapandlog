import Foundation
import SnapLogCore
import Testing

@Test func theSupportLinkIsAMessageToTheAddressShown() {
    #expect(SupportContact.address == "support@snapandlog.com")
    #expect(SupportContact.mailLink.absoluteString == "mailto:support@snapandlog.com")
}
