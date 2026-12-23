import SnapLogCore

extension APIClient {
    /// GET /api/foods/barcode/:code (`lookUpBarcode` in public/app.js): the product, or for a store's own
    /// number a food database knows, the question. Refused 404 when no database knows it, and 429 or 503
    /// marked `label` when the databases were not asked (`BarcodeOutcome(code:refusal:)`).
    func lookUpBarcode(_ code: String) async throws -> BarcodeAnswer {
        try await send(.get(BarcodeScan.lookUpPath(code)), as: BarcodeAnswer.self)
    }

    /// POST /api/foods/barcode/:code/keep (`yes` in `viewQuestion`): keeps the answer of this offer as the
    /// person's own numbers for the barcode, and gives back that copy. Refused 409 when the answer is
    /// gone, changed or already kept, 429 past the products an account holds, 507 with the storage full.
    func keepBarcode(_ barcode: String, offer: String) async throws -> Product {
        let request = try APIRequest.post(BarcodeKeep.path(barcode), json: BarcodeKeep(offer: offer))
        return try await send(request, as: BarcodeKept.self).product
    }

    /// POST /api/foods/barcode/:code/report (`labelReport`): another person's label, reported to the people who
    /// run the app. Refused 404 when others are no longer shown it, 429 past the reports an account may make,
    /// 507 with the storage full.
    func reportLabel(_ report: LabelReport) async throws {
        try await send(.post(report.path, json: report))
    }
}
