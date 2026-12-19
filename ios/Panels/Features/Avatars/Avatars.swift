import Foundation
import Observation

/// The Felt 2 catalog: 18 characters and 12 eyes, in the order of
/// server/managers/logic/avatar.ts. The server, the web app and the phone name a choice by
/// these keys. The order is the editor's order; never reorder or rename a key.
enum AvatarCatalog {
    static let characters = ["wizard", "toadstool", "racer", "diver", "ghost", "officer", "painter", "headphones", "press",
                             "jester", "director", "terminal", "daisy", "orbit", "flare", "kettle", "centurion", "wings"]
    static let eyes = ["deadpan", "round", "stern", "worried", "pips", "skeptic", "lizard", "joy", "spark", "spiral", "crosses", "hearts"]
    /// The editor's name for a key: "headphones" is "Headphones".
    static func label(_ key: String) -> String { key.prefix(1).uppercased() + key.dropFirst() }

    /// The thirteen colours any Manager can take, in token order.
    static let managerColours = (1...13).map { "colour-\($0)" }
    /// Every avatar colour, in the order of AVATAR_COLOURS: the thirteen, then the Chief's gold and steel.
    static let colours = managerColours + ["colour-gold", "colour-steel"]
    static let colourNames = ["Pink", "Crimson", "Orange", "Viridian", "Blue", "Cobalt", "Violet", "Leaf", "Magenta", "Rose",
                              "Azure", "Chocolate", "Purple", "Gold", "Steel"]
    /// The editor's swatches: a Manager has the thirteen, and the Chief steel and gold first.
    static func colours(for owner: AvatarOwner) -> [String] {
        owner == .chief ? ["colour-steel", "colour-gold"] + managerColours : managerColours
    }
    static func colourLabel(_ colour: String) -> String { colourNames[colours.firstIndex(of: colour) ?? 0] }
}

struct Avatar: Codable, Hashable, Sendable {
    let character: String
    let eyes: String
}

/// What an avatar shows: a character with eyes, in one colour.
struct AvatarLook: Hashable, Sendable {
    var avatar: Avatar
    /// `colour-<n>`, `colour-gold` or `colour-steel`.
    var colour: String
}

/// One avatar as `GET /api/avatars` reports it: each choice, or its default without one.
struct AvatarEntry: Decodable, Sendable, Equatable {
    var id: String?
    let avatar: Avatar
    let avatarDefault: Avatar
    let colour: String
    let colourDefault: String
    var look: AvatarLook { AvatarLook(avatar: avatar, colour: colour) }
}

/// `GET /api/avatars`: the Chief and every Manager, settled ones too.
struct AvatarsResponse: Decodable, Sendable, Equatable {
    let chief: AvatarEntry
    let managers: [AvatarEntry]
    func entry(_ owner: AvatarOwner) -> AvatarEntry? {
        switch owner {
        case .chief: chief
        case .manager(let id): managers.first { $0.id == id }
        }
    }
}

/// The Chief, or one Manager.
enum AvatarOwner: Hashable, Sendable {
    case chief, manager(String)
}

enum AvatarResources {
    /// Every avatar in one versioned read, so any screen refreshes when one changes.
    static let all = ResourceRegistration<AvatarsResponse>(key: "/api/avatars")
}

/// While the editor is open, its draft replaces the saved avatar on every screen, so a change
/// shows everywhere before Done.
@MainActor @Observable final class AvatarDrafts {
    static let shared = AvatarDrafts()
    private(set) var drafts: [AvatarOwner: AvatarLook] = [:]
    func set(_ owner: AvatarOwner, _ look: AvatarLook) { drafts[owner] = look }
    func clear(_ owner: AvatarOwner) { drafts[owner] = nil }
    /// What a screen shows for an owner: the draft, or the saved avatar and colour.
    func shown(_ owner: AvatarOwner, in response: AvatarsResponse?) -> AvatarLook? {
        guard let entry = response?.entry(owner) else { return nil }
        return drafts[owner] ?? entry.look
    }
}

extension APIClient {
    /// Saves the avatar and colour. Each default is saved as no choice, so the owner follows it.
    func saveAvatar(_ owner: AvatarOwner, _ look: AvatarLook, entry: AvatarEntry) async throws {
        struct Body: Encodable {
            let avatar: Avatar?, colour: String?
            func encode(to encoder: Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                // An explicit null clears the choice.
                try container.encode(avatar, forKey: .avatar)
                try container.encode(colour, forKey: .colour)
            }
            enum CodingKeys: String, CodingKey { case avatar, colour }
        }
        let path: String, method: String
        switch owner {
        case .chief: (path, method) = ("/api/workers/chief-of-staff/avatar", "PUT")
        case .manager(let id): (path, method) = ("/api/managers/\(id)", "PATCH")
        }
        var request = try self.request(try url(path))
        request.httpMethod = method; request.timeoutInterval = 25
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(avatar: look.avatar == entry.avatarDefault ? nil : look.avatar,
                                                         colour: look.colour == entry.colourDefault ? nil : look.colour))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}

extension AvatarCatalog {
    /// Shuffle: a character that no other Manager in the chosen colour uses, and new eyes.
    static func shuffled(for owner: AvatarOwner, from draft: Avatar, colour: String, in response: AvatarsResponse,
                         pick: ([Avatar]) -> Avatar? = { $0.randomElement() }) -> Avatar? {
        guard let entry = response.entry(owner) else { return nil }
        let others = ([response.chief] + response.managers.filter { owner != .manager($0.id ?? "") })
            .filter { $0 != entry && $0.colour == colour }.map(\.avatar.character)
        var pool: [Avatar] = []
        for character in AvatarCatalog.characters where !others.contains(character) && character != draft.character {
            for eyes in AvatarCatalog.eyes where eyes != draft.eyes { pool.append(Avatar(character: character, eyes: eyes)) }
        }
        return pick(pool)
    }
}
