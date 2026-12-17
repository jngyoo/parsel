# Parsel

**AI knows everything you know. Parsel knows who you can tell.**

Parsel is an AI that understands how your meetings, projects and people connect, and speaks to each person accordingly.

**Status:** Early prototype

## The problem

Meetings do not stand alone. Each one belongs to a project, and each one involves people you have a history with. The same person can be on two projects. The same project can include a client, a teammate and your manager.

You keep this web in your head. When you talk to someone, you know which project they care about, what they have already heard and what is not theirs to know.

AI meeting notes do not. They see a list of separate meetings, so they can tell you what was said, but not what it means for the person in front of you.

## Principles

1. **Knowing something and being allowed to share it are different.** Parsel stores who heard a fact separately from who may be told it. Attending a meeting does not grant permission.
2. **AI proposes, you decide twice.** Before drafting, you decide what this person may know. Before sending, you decide whether the message is right. AI prepares both decisions and makes neither.
3. **Keep secrets out of the prompt instead of asking the model to keep them.** The drafting model receives only what you approved for that person. It cannot leak what it never saw.
4. **When in doubt, ask.** Undecided or conflicting facts are marked for your review. They are not guessed at, and they do not enter a draft until you decide.
5. **Every memory has a source.** Each fact links to the sentence it came from. When a later meeting changes a fact, the old one is kept as history.

## How it works

Here is a small example: three meetings, two projects, three people.

```mermaid
flowchart LR
    App([Mobile app]) --- M1[Client call]
    App --- M3[App check-in]
    Web([Website]) --- M2[Website kickoff]
    M1 --- Sam((Sam, client))
    M2 --- Jo((Jo, your manager))
    M2 --- Alex((Alex, designer))
    M3 --- Alex
```

- **Client call:** you tell Sam the app launches on Mar 3.
- **Website kickoff:** Jo decides that Alex will work on the website for a week.
- **App check-in:** without Alex, the app launch moves to Mar 10.

**1. Connect.** Parsel links each meeting to its project and its people, and pulls out what was decided.

**2. Understand.** It follows the links. The app is late *because of* the website. Sam still believes Mar 3. Sam is a client on one project and has no view of the other.

**3. Speak.** You ask for an update on the launch, and the answer depends on who it is for:

| To Sam, the client | To Jo, your manager |
|---|---|
| "The app launch is moving from Mar 3 to Mar 10." | "Moving Alex to the website pushes the app launch to Mar 10. Sam still expects Mar 3." |
| Corrects the date Sam knows. Does not mention the other project | Connects the two projects, because Jo is responsible for both |

Before anything is written, you see what Parsel plans to use and what it plans to hold back, and you approve it.

## How it is built

**A map of your work.** Projects, people, meetings and facts are stored in Postgres, together with the links between them: who is on which project and in what role, who was in which meeting, what each person has heard, and which fact replaced or caused another.

**AI for language, the map for facts.** AI reads a transcript and proposes new facts and links. When you want to tell someone something, the database uses the map to select what is relevant and allowed for that person. AI then writes from that selection only, and a separate step checks the final text for anything that should not be there.
