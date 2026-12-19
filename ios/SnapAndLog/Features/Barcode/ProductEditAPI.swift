import SnapLogCore

extension APIClient {
    /// PUT /api/foods/barcode/:code (`save` in `viewProductEdit`): the product's numbers per 100 g (or ml)
    /// as this person's own, and gives back their row. Refused in the server's words: 400 for what it does
    /// not take (a name of only spaces), 429 past the products an account holds, 507 with the storage full.
    func saveProductNumbers(_ barcode: String, _ body: ProductEditBody) async throws -> Product {
        let request = try APIRequest.put(ProductEditBody.path(barcode), json: body)
        return try await send(request, as: BarcodeKept.self).product
    }

    /// POST /api/foods/barcode/:code/serving-guess (`askServingGuess`): the product, with the AI's guess at
    /// its usual serving in `servingGuess`, or none. Asked once as the amount screen opens; the server
    /// answers within its own time limit, and any refusal leaves the screen as it was.
    func askServingGuess(_ barcode: String) async throws -> Product {
        try await send(.post(ServingGuessRequest.path(barcode)), as: BarcodeKept.self).product
    }
}
